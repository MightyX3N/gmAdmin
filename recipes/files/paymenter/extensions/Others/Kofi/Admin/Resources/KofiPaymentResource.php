<?php

namespace Paymenter\Extensions\Others\Kofi\Admin\Resources;

use App\Models\User;
use Filament\Actions\Action;
use Filament\Forms\Components\Select;
use Filament\Resources\Resource;
use Filament\Tables\Columns\TextColumn;
use Filament\Tables\Filters\SelectFilter;
use Filament\Tables\Table;
use Paymenter\Extensions\Others\Kofi\Admin\Resources\KofiPaymentResource\Pages\ListKofiPayments;
use Paymenter\Extensions\Others\Kofi\Models\KofiPayment;

/** Ko-fi payments: the ones it couldn't match wait here until the admin gives them to an account */
class KofiPaymentResource extends Resource
{
    protected static ?string $model = KofiPayment::class;

    protected static ?string $navigationLabel = 'Ko-fi payments';

    protected static ?string $modelLabel = 'Ko-fi payment';

    protected static string|\BackedEnum|null $navigationIcon = 'ri-cup-line';

    protected static string|\UnitEnum|null $navigationGroup = 'Administration';

    public static function getNavigationBadge(): ?string
    {
        $n = KofiPayment::where('status', 'waiting')->count();

        return $n ? (string) $n : null;
    }

    public static function table(Table $table): Table
    {
        return $table
            ->defaultSort('created_at', 'desc')
            ->columns([
                TextColumn::make('created_at')->label('When')->dateTime(),
                TextColumn::make('type'),
                TextColumn::make('from_name')->label('From'),
                TextColumn::make('email'),
                TextColumn::make('amount')->formatStateUsing(fn ($state, $record) => $state . ' ' . $record->currency),
                TextColumn::make('tier_name')->label('Membership'),
                TextColumn::make('status')->badge()->color(fn ($state) => match ($state) { 'waiting' => 'warning', default => 'success' })
                    ->formatStateUsing(fn ($state) => match ($state) { 'waiting' => 'Not matched', 'given' => 'Given', default => 'Matched' }),
                TextColumn::make('user.email')->label('Account'),
                TextColumn::make('note')->wrap(),
            ])
            ->filters([
                SelectFilter::make('status')->options(['waiting' => 'Not matched', 'matched' => 'Matched', 'given' => 'Given']),
            ])
            ->recordActions([
                Action::make('give')
                    ->label('Give to an account')
                    ->visible(fn ($record) => $record->status === 'waiting')
                    ->schema([
                        Select::make('user_id')->label('Account')->searchable()->required()
                            ->getSearchResultsUsing(fn (string $search) => User::where('email', 'like', "%{$search}%")->orWhere('first_name', 'like', "%{$search}%")->limit(20)->pluck('email', 'id'))
                            ->getOptionLabelUsing(fn ($value) => User::find($value)?->email),
                    ])
                    ->action(function ($record, array $data) {
                        $user = User::findOrFail($data['user_id']);
                        $ext = \App\Models\Extension::where('extension', 'Kofi')->firstOrFail();
                        \App\Helpers\ExtensionHelper::getExtension('other', 'Kofi', $ext->settings)->give($record, $user, 'given');
                    }),
            ]);
    }

    public static function canCreate(): bool
    {
        return false;
    }

    public static function getPages(): array
    {
        return ['index' => ListKofiPayments::route('/')];
    }
}

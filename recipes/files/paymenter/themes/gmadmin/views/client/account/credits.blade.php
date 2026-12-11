{{-- Credits: the balance, adding credits, Ko-fi, and what changed it --}}
@php
    $currency = config('settings.default_currency');
    $rate = (float) config('settings.gmadmin_rate', 100);
    $balance = (float) (Auth::user()->credits()->where('currency_code', $currency)->value('amount') ?? 0);
    $money = fn ($v) => (fmod((float) $v, 1) == 0 ? number_format((float) $v, 0) : number_format((float) $v, 2)) . ' ' . $currency;
    $kofi = \App\Models\Extension::where('extension', 'Kofi')->where('enabled', true)->first();
    $kofiPage = $kofi ? $kofi->settings()->where('key', 'page_url')->value('value') : null;
    $code = Auth::user()->properties()->where('key', 'gmadmin_code')->value('value');
    $history = \Illuminate\Support\Facades\Schema::hasTable('ext_gmadmin_credit_log')
        ? \Illuminate\Support\Facades\DB::table('ext_gmadmin_credit_log')->where('user_id', Auth::id())->orderByDesc('id')->limit(30)->get() : collect();
    $quick = array_values(array_filter([5, 10, 25], fn ($v) => $v >= (float) config('settings.credits_minimum_deposit', 0) && $v <= (float) config('settings.credits_maximum_deposit', 1e9)));
@endphp
<div class="max-w-[1100px] mx-auto px-6 py-6 flex flex-col gap-5">
    <x-gm.heading title="Credits" :sub="'You have ' . number_format(round($balance * $rate)) . ' credits (' . $money($balance) . '). Renewals and the assistant use them.'" />
    <x-gm.card title="Add credits">
        <form wire:submit.prevent="addCredit" class="flex flex-col gap-3">
            <div class="flex gap-2 flex-wrap">
                @foreach ($quick as $v)
                <x-gm.btn wire:click="$set('amount', {{ $v }})" class="{{ (float) $amount == $v ? '!border-primary' : '' }}">{{ $money($v) }}</x-gm.btn>
                @endforeach
                <input aria-label="Other amount" placeholder="Other amount" type="number" step="0.01" wire:model.live.debounce.250ms="amount"
                    class="w-[150px] min-h-10 rounded-lg border border-neutral bg-background px-3 text-sm" />
            </div>
            <div class="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                <div class="flex flex-col gap-1.5">
                    <label for="gm-gateway" class="text-sm font-medium">Pay with</label>
                    <select id="gm-gateway" wire:model.live="gateway" class="min-h-10 rounded-lg border border-neutral bg-background px-3 text-sm">
                        @foreach ($gateways as $g)
                        <option value="{{ $g->id }}">{{ $g->name }}</option>
                        @endforeach
                    </select>
                    @if (count($gateways) === 0)<span class="text-xs text-warning">No way to pay is turned on yet.</span>@endif
                </div>
            </div>
            @error('amount')<span class="text-xs text-error">{{ $message }}</span>@enderror
            <div><x-gm.btn primary type="submit" wire:loading.attr="disabled">Add credits</x-gm.btn></div>
        </form>
    </x-gm.card>
    @if ($kofi)
    <x-gm.card title="Or on Ko-fi">
        <span class="text-sm">Pay on @if ($kofiPage)<a href="{{ $kofiPage }}" class="underline" target="_blank" rel="noopener">{{ preg_replace('#^https?://#', '', $kofiPage) }}</a>@else Ko-fi @endif with this account's email{!! $code ? ', or write <b>' . e($code) . '</b> in the message' : '' !!}. The credits come here by themselves.</span>
    </x-gm.card>
    @endif
    <x-gm.card title="History">
        @if ($history->isEmpty())
        <span class="text-sm text-muted">Nothing yet.</span>
        @else
        <div class="overflow-x-auto">
            <table class="w-full text-sm">
                <thead><tr class="text-left text-muted"><th class="py-2 pr-3 font-medium">Date</th><th class="py-2 pr-3 font-medium">What</th><th class="py-2 font-medium">Credits</th></tr></thead>
                <tbody>
                    @foreach ($history as $h)
                    <tr class="border-t border-neutral"><td class="py-2 pr-3">{{ \Carbon\Carbon::parse($h->created_at)->format('j M') }}</td><td class="py-2 pr-3">{{ $h->what }}</td>
                        <td class="py-2">{{ $h->amount > 0 ? '+' : '−' }}{{ number_format(abs(round($h->amount * $rate))) }}</td></tr>
                    @endforeach
                </tbody>
            </table>
        </div>
        @endif
    </x-gm.card>
</div>

<?php

namespace Paymenter\Extensions\Others\Kofi\Admin\Resources\KofiPaymentResource\Pages;

use Filament\Resources\Pages\ListRecords;
use Paymenter\Extensions\Others\Kofi\Admin\Resources\KofiPaymentResource;

class ListKofiPayments extends ListRecords
{
    protected static string $resource = KofiPaymentResource::class;
}

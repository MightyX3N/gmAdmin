<?php

namespace Paymenter\Extensions\Servers\GmAdmin;

use App\Models\Credit;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/** Writes down every change to someone's credits, with what it was for (shown on the Credits page) */
class Ledger
{
    /** what the next change is for (set just before the change) */
    public static ?string $what = null;

    public static function watch(): void
    {
        Credit::saved(function (Credit $c) {
            $before = (float) ($c->getOriginal('amount') ?? 0);
            if (!$c->wasRecentlyCreated && !$c->wasChanged('amount')) {
                return;
            }
            $diff = round((float) $c->amount - ($c->wasRecentlyCreated ? 0 : $before), 2);
            if ($diff == 0.0 || !self::ready()) {
                return;
            }
            $what = self::$what ?? ($diff > 0 ? 'Added credits' : 'Paid an invoice');
            self::$what = null;
            DB::table('ext_gmadmin_credit_log')->insert(['user_id' => $c->user_id, 'amount' => $diff, 'what' => mb_substr($what, 0, 250), 'created_at' => now()]);
        });
    }

    private static function ready(): bool
    {
        static $ok = null;

        return $ok ??= Schema::hasTable('ext_gmadmin_credit_log');
    }
}

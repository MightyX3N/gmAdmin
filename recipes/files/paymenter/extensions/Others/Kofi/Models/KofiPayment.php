<?php

namespace Paymenter\Extensions\Others\Kofi\Models;

use App\Models\User;
use Illuminate\Database\Eloquent\Model;

class KofiPayment extends Model
{
    protected $table = 'ext_kofi_payments';

    protected $guarded = [];

    public function user()
    {
        return $this->belongsTo(User::class);
    }
}

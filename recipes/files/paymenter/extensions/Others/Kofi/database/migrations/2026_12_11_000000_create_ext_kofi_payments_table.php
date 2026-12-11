<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('ext_kofi_payments')) {
            return;
        }
        Schema::create('ext_kofi_payments', function (Blueprint $table) {
            $table->id();
            $table->string('kofi_id')->unique();
            $table->string('type');
            $table->string('email')->nullable();
            $table->string('from_name')->nullable();
            $table->text('message')->nullable();
            $table->decimal('amount', 17, 2);
            $table->string('currency', 3);
            $table->string('tier_name')->nullable();
            // matched: credits added; waiting: no account found (or another currency); given: the admin gave it to an account
            $table->string('status');
            $table->unsignedBigInteger('user_id')->nullable();
            $table->string('note')->nullable();
            $table->timestamps();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('ext_kofi_payments');
    }
};

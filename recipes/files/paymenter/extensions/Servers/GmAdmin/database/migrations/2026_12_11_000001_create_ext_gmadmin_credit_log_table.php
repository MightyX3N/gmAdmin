<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('ext_gmadmin_credit_log')) {
            return;
        }
        // what changed someone's credits (Paymenter keeps only the balance)
        Schema::create('ext_gmadmin_credit_log', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('user_id')->index();
            $table->decimal('amount', 17, 2);
            $table->string('what');
            $table->timestamp('created_at')->nullable();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('ext_gmadmin_credit_log');
    }
};

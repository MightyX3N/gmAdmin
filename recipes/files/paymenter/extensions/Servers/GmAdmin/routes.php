<?php

use Illuminate\Support\Facades\Route;
use Paymenter\Extensions\Servers\GmAdmin\Api;
use Paymenter\Extensions\Servers\GmAdmin\Buy;
use Paymenter\Extensions\Servers\GmAdmin\SignIn;

Route::group(['middleware' => ['web']], function () {
    Route::get('/gmadmin/sign-in', [SignIn::class, 'start'])->name('gmadmin.sign-in');
    Route::get('/gmadmin/sign-in/callback', [SignIn::class, 'callback'])->name('gmadmin.sign-in.callback');
});
Route::group(['middleware' => ['web', 'auth']], function () {
    Route::get('/gmadmin/buy', Buy::class)->name('gmadmin.buy');
});
// gmAdmin itself (signed with the shared secret; no session, no CSRF)
Route::post('/gmadmin/api', [Api::class, 'handle'])->name('gmadmin.api');

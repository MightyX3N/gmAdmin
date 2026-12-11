<?php

namespace Paymenter\Extensions\Servers\GmAdmin;

use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;

/**
 * Someone who isn't signed in is signed in with gmAdmin: there is no login page. Paymenter's own login stays at
 * /login?local, for its admin account, in case gmAdmin is ever down.
 */
class AutoSignIn
{
    private const OPEN = ['gmadmin/sign-in*', 'gmadmin/api', 'livewire/*', 'extensions/*', 'storage/*', 'build/*', 'default/*', 'gmadmin-theme/*', 'up', '2fa', 'password/*', 'email/verify*', 'api/*', 'oauth/*', 'favicon.ico'];

    public function handle(Request $request, Closure $next)
    {
        if (!Auth::guest() || !in_array($request->method(), ['GET', 'HEAD']) || $request->expectsJson()) {
            return $next($request);
        }
        if ($request->is(...self::OPEN)) {
            return $next($request);
        }
        if ($request->is('login') && $request->has('local')) {
            return $next($request);
        }
        // the page they wanted (the login page itself means: where Paymenter would send them after it)
        if (!$request->is('login', 'register')) {
            session()->put('url.intended', $request->fullUrl());
        }

        return redirect('/gmadmin/sign-in');
    }
}

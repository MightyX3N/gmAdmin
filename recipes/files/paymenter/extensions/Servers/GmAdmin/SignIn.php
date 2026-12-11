<?php

namespace Paymenter\Extensions\Servers\GmAdmin;

use App\Actions\Auth\Login;
use App\Models\Property;
use App\Models\User;
use Illuminate\Http\Request;
use Illuminate\Routing\Controller;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Str;

/**
 * Sign in with gmAdmin (OpenID Connect, code flow): gmAdmin's login when they aren't logged in there, nothing
 * otherwise. The first time, a Paymenter account is made for them (or one with their email is linked).
 */
class SignIn extends Controller
{
    private function redirectUri(): string
    {
        return url('/gmadmin/sign-in/callback');
    }

    public function start(Request $request)
    {
        if (Auth::check()) {
            return redirect()->intended('/');
        }
        $state = Str::random(40);
        $nonce = Str::random(40);
        session()->put('gmadmin_oidc', ['state' => $state, 'nonce' => $nonce]);
        $query = http_build_query([
            'response_type' => 'code',
            'client_id' => Config::get('client_id'),
            'redirect_uri' => $this->redirectUri(),
            'scope' => 'openid profile email',
            'state' => $state,
            'nonce' => $nonce,
        ]);

        return redirect()->away(rtrim((string) Config::get('issuer'), '/') . '/auth?' . $query);
    }

    public function callback(Request $request)
    {
        $saved = session()->pull('gmadmin_oidc');
        if (!$saved || !hash_equals($saved['state'], (string) $request->query('state'))) {
            return redirect('/gmadmin/sign-in');
        }
        if ($request->query('error')) {
            // they pressed Cancel in gmAdmin: back to the panel
            return redirect()->away(rtrim((string) Config::get('panel_url'), '/') . '/');
        }
        $internal = rtrim((string) Config::get('issuer_internal'), '/');
        $token = Http::asForm()->timeout(15)->withBasicAuth((string) Config::get('client_id'), (string) Config::get('client_secret'))
            ->post($internal . '/token', [
                'grant_type' => 'authorization_code',
                'code' => (string) $request->query('code'),
                'redirect_uri' => $this->redirectUri(),
            ]);
        if (!$token->successful() || !$token->json('access_token')) {
            abort(502, 'gmAdmin did not sign you in: ' . ($token->json('error_description') ?? $token->status()));
        }
        $me = Http::withToken($token->json('access_token'))->timeout(15)->get($internal . '/me');
        if (!$me->successful() || !$me->json('sub') || !$me->json('email')) {
            abort(502, 'gmAdmin did not say who you are.');
        }
        $user = $this->userFor($me->json());
        (new Login)->execute($user, true);

        return redirect()->intended('/');
    }

    /** The Paymenter account of a gmAdmin account: by its gmAdmin id, else its email (made when there is none) */
    public static function userFor(array $who): User
    {
        $uuid = (string) $who['sub'];
        $id = Property::where('model_type', User::class)->where('key', 'gmadmin_uuid')->where('value', $uuid)->value('model_id');
        $user = $id ? User::find($id) : null;
        if (!$user) {
            $user = User::where('email', $who['email'])->first();
        }
        if (!$user) {
            $user = User::create([
                'first_name' => Str::limit((string) ($who['preferred_username'] ?? $who['name'] ?? 'gmAdmin'), 60, ''),
                'last_name' => '',
                'email' => $who['email'],
                'password' => Hash::make(Str::random(48)),
            ]);
            $user->forceFill(['email_verified_at' => now()])->save();
        } elseif ($user->email !== $who['email'] && !User::where('email', $who['email'])->exists()) {
            // their email changed in gmAdmin
            $user->update(['email' => $who['email']]);
        }
        Property::updateOrCreate(['model_type' => User::class, 'model_id' => $user->id, 'key' => 'gmadmin_uuid'], ['name' => 'gmAdmin account', 'value' => $uuid]);
        if (!empty($who['account_code'])) {
            Property::updateOrCreate(['model_type' => User::class, 'model_id' => $user->id, 'key' => 'gmadmin_code'], ['name' => 'Account code', 'value' => (string) $who['account_code']]);
        }

        return $user;
    }
}

<?php

namespace Paymenter\Extensions\Servers\GmAdmin;

use App\Attributes\ExtensionMeta;
use App\Classes\Extension\Server;
use App\Models\Service;
use Exception;
use Illuminate\Contracts\Http\Kernel;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Route;

/**
 * gmAdmin: what people buy here (tiers, node classes, a bigger pool, test pools, pools the host gives) is changed
 * in gmAdmin when it is paid, renewed, upgraded, suspended or ends. Also: signing in with gmAdmin (by itself, no
 * login page), and the routes gmAdmin itself uses (products in step with its Pricing, balances).
 * Installed and set up by gmAdmin (Payments → Install Paymenter). MIT.
 */
#[ExtensionMeta(
    name: 'gmAdmin',
    description: 'Hosting in gmAdmin: pools, node classes and test pools, and Sign in with gmAdmin.',
    version: '1.0.0',
    author: 'gmAdmin',
    url: 'https://github.com/MightyX3N/gmAdmin',
)]
class GmAdmin extends Server
{
    public function getConfig($values = []): array
    {
        return [
            ['name' => 'gmadmin_url', 'label' => 'gmAdmin, as Paymenter reaches it', 'type' => 'text', 'required' => true],
            ['name' => 'panel_url', 'label' => 'gmAdmin, as people reach it', 'type' => 'text', 'required' => true],
            ['name' => 'api_key', 'label' => 'gmAdmin application API key', 'type' => 'password', 'required' => true, 'encrypted' => true],
            ['name' => 'secret', 'label' => 'Shared secret (what gmAdmin sends here is signed with it)', 'type' => 'password', 'required' => true, 'encrypted' => true],
            ['name' => 'client_id', 'label' => 'Sign in with gmAdmin: client id', 'type' => 'text', 'required' => true],
            ['name' => 'client_secret', 'label' => 'Sign in with gmAdmin: client secret', 'type' => 'password', 'required' => true, 'encrypted' => true],
            ['name' => 'issuer', 'label' => 'Sign in with gmAdmin: issuer (as people reach it)', 'type' => 'text', 'required' => true],
            ['name' => 'issuer_internal', 'label' => 'Sign in with gmAdmin: issuer (as Paymenter reaches it)', 'type' => 'text', 'required' => true],
        ];
    }

    public function installed()
    {
        \App\Helpers\ExtensionHelper::runMigrations('extensions/Servers/GmAdmin/database/migrations');
    }

    public function getProductConfig($values = []): array
    {
        return [
            ['name' => 'what', 'label' => 'What it is in gmAdmin (set by gmAdmin: tier:<id>, class:<id>, units, test, pool)', 'type' => 'text', 'required' => true],
        ];
    }

    public function testConfig(): bool|string
    {
        try {
            $this->event('test', null);

            return true;
        } catch (Exception $e) {
            return $e->getMessage();
        }
    }

    public function boot()
    {
        require __DIR__ . '/routes.php';
        Ledger::watch();
        \Livewire\Livewire::component('gmadmin.buy', Buy::class);
        \Illuminate\Support\Facades\View::addNamespace('gmadmin', __DIR__ . '/resources/views');
        // people who aren't signed in are signed in with gmAdmin (no login page)
        app(Kernel::class)->appendMiddlewareToGroup('web', AutoSignIn::class);
        Event::listen('navigation', fn () => [
            'name' => 'Back to the panel',
            'url' => rtrim((string) $this->config('panel_url'), '/') . '/',
            'icon' => 'ri-arrow-left',
            'separator' => true,
            'children' => [],
        ]);
    }

    /** Tells gmAdmin what happened to something bought here */
    public function event(string $event, ?Service $service, array $settings = [], array $properties = []): array
    {
        $body = ['event' => $event];
        if ($service) {
            $user = $service->user;
            $body['service'] = [
                'id' => $service->id,
                'what' => $settings['what'] ?? null,
                'status' => $service->status,
                'price' => (float) $service->price,
                'currency' => $service->currency_code,
                'period' => $service->plan ? ['unit' => $service->plan->billing_unit, 'count' => $service->plan->billing_period, 'type' => $service->plan->type] : null,
                'expires_at' => $service->expires_at?->toIso8601String(),
                'properties' => $properties,
                'ref' => $service->properties()->where('key', 'gmadmin_ref')->value('value'),
            ];
            $body['user'] = [
                'id' => $user->id,
                'email' => $user->email,
                'uuid' => $user->properties()->where('key', 'gmadmin_uuid')->value('value'),
            ];
        }
        $res = Http::withToken((string) $this->config('api_key'))->acceptJson()->timeout(30)
            ->post(rtrim((string) $this->config('gmadmin_url'), '/') . '/api/application/billing/event', $body);
        if (!$res->successful()) {
            throw new Exception('gmAdmin: ' . ($res->json('error') ?? $res->body()));
        }

        return $res->json() ?? [];
    }

    public function createServer(Service $service, $settings, $properties)
    {
        return $this->event('create', $service, $settings, $properties);
    }

    public function suspendServer(Service $service, $settings, $properties)
    {
        return $this->event('suspend', $service, $settings, $properties);
    }

    public function unsuspendServer(Service $service, $settings, $properties)
    {
        return $this->event('unsuspend', $service, $settings, $properties);
    }

    public function terminateServer(Service $service, $settings, $properties)
    {
        return $this->event('terminate', $service, $settings, $properties);
    }

    public function upgradeServer(Service $service, $settings, $properties)
    {
        return $this->event('upgrade', $service, $settings, $properties);
    }

    public function getActions(Service $service, $settings, $properties): array
    {
        return [
            ['type' => 'button', 'label' => 'Open gmAdmin', 'url' => rtrim((string) $this->config('panel_url'), '/') . '/account/billing'],
        ];
    }
}

<?php

namespace Paymenter\Extensions\Servers\GmAdmin;

use App\Helpers\ExtensionHelper;
use App\Models\Credit;
use App\Models\Gateway;
use App\Models\Invoice;
use App\Models\Order;
use App\Models\Plan;
use App\Models\Product;
use App\Models\Property;
use App\Models\Service;
use App\Models\User;
use Exception;
use Illuminate\Http\Request;
use Illuminate\Routing\Controller;
use Illuminate\Support\Facades\DB;

/**
 * What gmAdmin asks of Paymenter: POST /gmadmin/api with { action, … }, signed with the shared secret
 * (X-GmAdmin-Signature: sha256=<HMAC of the body>). Money is in the default currency; gmAdmin turns it into credits.
 */
class Api extends Controller
{
    public function handle(Request $request)
    {
        $secret = (string) Config::get('secret');
        $want = 'sha256=' . hash_hmac('sha256', $request->getContent(), $secret);
        if ($secret === '' || !hash_equals($want, (string) $request->header('X-GmAdmin-Signature'))) {
            return response()->json(['error' => 'Not signed by gmAdmin.'], 401);
        }
        $b = json_decode($request->getContent(), true) ?? [];
        try {
            $out = match ($b['action'] ?? '') {
                'status' => $this->status(),
                'sync' => Sync::run($b['pricing'] ?? []),
                'user' => ['id' => $this->user($b)->id],
                'summary' => $this->summary($this->user($b)),
                'charge' => $this->charge($this->user($b), (float) ($b['amount'] ?? 0), (string) ($b['what'] ?? 'Used')),
                'credit' => $this->credit($this->user($b), (float) ($b['amount'] ?? 0), (string) ($b['what'] ?? 'Credits')),
                'bill' => $this->bill($this->user($b), $b),
                'end' => $this->end((string) ($b['ref'] ?? ''), (int) ($b['service'] ?? 0)),
                'adopt' => $this->adopt($this->user($b), $b),
                'balances' => $this->balances(),
                default => throw new Exception('No such action.'),
            };
        } catch (Exception $e) {
            return response()->json(['error' => $e->getMessage()], 400);
        }

        return response()->json($out);
    }

    private function currency(): string
    {
        return (string) config('settings.default_currency', 'USD');
    }

    private function user(array $b): User
    {
        $who = $b['user'] ?? [];
        if (empty($who['uuid']) || empty($who['email'])) {
            throw new Exception('Which account?');
        }

        return SignIn::userFor(['sub' => $who['uuid'], 'email' => $who['email'], 'preferred_username' => $who['name'] ?? null, 'account_code' => $who['code'] ?? null]);
    }

    private function balanceOf(User $user): float
    {
        return (float) ($user->credits()->where('currency_code', $this->currency())->value('amount') ?? 0);
    }

    /** Paymenter is there; the ways to pay that are on */
    private function status(): array
    {
        return [
            'ok' => true,
            'currency' => $this->currency(),
            'url' => config('app.url'),
            'gateways' => Gateway::all()->map(fn ($g) => ['name' => $g->name, 'extension' => $g->extension, 'enabled' => (bool) $g->enabled])->values(),
            'others' => \App\Models\Extension::where('type', 'other')->get()->map(fn ($e) => ['name' => $e->name, 'extension' => $e->extension, 'enabled' => (bool) $e->enabled])->values(),
        ];
    }

    /** Someone's credits, what they have (with how it renews), their open invoices, and where to buy or upgrade */
    private function summary(User $user): array
    {
        $services = Service::where('user_id', $user->id)->whereIn('status', ['active', 'suspended', 'pending'])->with(['product', 'plan'])->get()->map(function ($s) {
            $what = $s->product?->settings()->where('key', 'what')->value('value');

            return [
                'id' => $s->id,
                'name' => $s->product?->name,
                'what' => $what,
                'status' => $s->status,
                'price' => (float) $s->price,
                'period' => $s->plan ? ['unit' => $s->plan->billing_unit, 'count' => $s->plan->billing_period, 'type' => $s->plan->type] : null,
                'expires_at' => $s->expires_at?->toIso8601String(),
                'url' => route('services.show', $s),
                'upgrade_url' => $s->upgradable ? route('services.upgrade', $s) : null,
                'ref' => $s->properties()->where('key', 'gmadmin_ref')->value('value'),
            ];
        })->values();
        $open = Invoice::where('user_id', $user->id)->where('status', 'pending')->get()->map(fn ($i) => ['id' => $i->id, 'total' => (float) $i->total, 'url' => route('invoices.show', $i)])->values();
        $buy = Product::where('hidden', false)->whereNotNull('server_id')->with('category')->get()->mapWithKeys(fn ($p) => [
            ($p->settings()->where('key', 'what')->value('value') ?? 'p' . $p->id) => route('products.checkout', ['category' => $p->category, 'product' => $p]),
        ]);

        return [
            'balance' => $this->balanceOf($user),
            'currency' => $this->currency(),
            'services' => $services,
            'open' => $open,
            'buy' => $buy,
            'links' => [
                'credits' => route('account.credits'),
                'invoices' => route('invoices'),
                'services' => route('services'),
                'store' => url('/'),
            ],
        ];
    }

    /** Takes credits (the assistant's questions): refused when there aren't enough */
    private function charge(User $user, float $amount, string $what): array
    {
        if ($amount <= 0) {
            return ['balance' => $this->balanceOf($user)];
        }

        return DB::transaction(function () use ($user, $amount, $what) {
            $c = $user->credits()->where('currency_code', $this->currency())->lockForUpdate()->first();
            if (!$c || (float) $c->amount < $amount) {
                throw new Exception('Not enough credits.');
            }
            $c->amount = round((float) $c->amount - $amount, 2);
            Ledger::$what = $what;
            $c->save();

            return ['balance' => (float) $c->amount];
        });
    }

    /** Adds (or takes) credits: balances copied from gmAdmin */
    private function credit(User $user, float $amount, string $what): array
    {
        return DB::transaction(function () use ($user, $amount, $what) {
            $c = $user->credits()->where('currency_code', $this->currency())->lockForUpdate()->first();
            if (!$c) {
                $c = Credit::create(['user_id' => $user->id, 'currency_code' => $this->currency(), 'amount' => 0]);
            }
            $c->amount = max(0, round((float) $c->amount + $amount, 2));
            Ledger::$what = $what;
            $c->save();

            return ['balance' => (float) $c->amount];
        });
    }

    /**
     * Something gmAdmin sells at its own price (a test pool the host accepted, a pool the host gives with a price):
     * a service for it and its first invoice. When it is paid, gmAdmin is told (create) with the same ref.
     */
    private function bill(User $user, array $b): array
    {
        $what = (string) ($b['what'] ?? '');
        $product = Product::whereHas('settings', fn ($q) => $q->where('key', 'what')->where('value', $what))->first();
        if (!$product) {
            throw new Exception("No product for {$what}: save Pricing in gmAdmin first.");
        }
        $unit = (string) ($b['period']['unit'] ?? 'month');
        $count = max(1, (int) ($b['period']['count'] ?? 1));
        $once = ($b['period']['type'] ?? '') === 'one-time';
        $plan = $product->plans()->where('type', $once ? 'one-time' : 'recurring')->when(!$once, fn ($q) => $q->where('billing_unit', $unit)->where('billing_period', $count))->first();
        if (!$plan) {
            $plan = $product->plans()->create(['name' => $once ? 'Once' : "Every {$count} {$unit}", 'type' => $once ? 'one-time' : 'recurring', 'billing_period' => $once ? null : $count, 'billing_unit' => $once ? null : $unit]);
            $plan->prices()->create(['price' => 0, 'currency_code' => $this->currency()]);
        }
        $price = round((float) ($b['price'] ?? 0), 2);

        return DB::transaction(function () use ($user, $product, $plan, $price, $b) {
            $order = Order::create(['user_id' => $user->id, 'currency_code' => $this->currency()]);
            $service = Service::create([
                'order_id' => $order->id, 'product_id' => $product->id, 'plan_id' => $plan->id, 'quantity' => 1, 'price' => $price,
                'status' => Service::STATUS_PENDING, 'user_id' => $user->id, 'currency_code' => $this->currency(),
            ]);
            $service->properties()->create(['key' => 'gmadmin_ref', 'name' => 'gmAdmin', 'value' => (string) ($b['ref'] ?? '')]);
            if (!empty($b['label'])) {
                $service->forceFill(['label' => (string) $b['label']])->save();
            }
            $invoice = Invoice::where('user_id', $user->id)->whereHas('items', fn ($q) => $q->where('reference_type', Service::class)->where('reference_id', $service->id))->first();
            if (!$invoice) {
                $invoice = Invoice::create(['user_id' => $user->id, 'currency_code' => $this->currency(), 'due_at' => now(), 'status' => Invoice::STATUS_PENDING]);
                $invoice->items()->create(['description' => (string) ($b['label'] ?? $product->name), 'quantity' => 1, 'price' => $price, 'reference_type' => Service::class, 'reference_id' => $service->id]);
            }
            if ($price <= 0) {
                ExtensionHelper::addPayment($invoice->id, null, amount: 0);
            }

            return ['service' => $service->id, 'invoice' => $invoice->id, 'invoice_url' => route('invoices.show', $invoice)];
        });
    }

    /** gmAdmin ended something it billed (the host ended the pool): it stops renewing */
    private function end(string $ref, int $service): array
    {
        $ids = $service ? collect([$service]) : Property::where('model_type', Service::class)->where('key', 'gmadmin_ref')->where('value', $ref)->pluck('model_id');
        foreach (Service::whereIn('id', $ids)->get() as $s) {
            $s->invoices()->where('status', 'pending')->get()->each(fn ($i) => $i->update(['status' => 'cancelled']));
            $s->update(['status' => Service::STATUS_CANCELLED]);
        }

        return ['ended' => count($ids)];
    }

    /**
     * Something paid for in gmAdmin before Paymenter: an active service until it ends, renewing from then here
     * (no invoice now, and gmAdmin isn't told: it has it already)
     */
    private function adopt(User $user, array $b): array
    {
        $what = (string) ($b['what'] ?? '');
        $product = Product::whereHas('settings', fn ($q) => $q->where('key', 'what')->where('value', $what))->first();
        if (!$product) {
            throw new Exception("No product for {$what}.");
        }
        $unit = in_array($b['period'] ?? '', ['hour', 'day', 'week', 'month', 'year']) ? $b['period'] : 'month';
        $plan = $product->plans()->where('type', 'recurring')->where('billing_unit', $unit)->first() ?? $product->plans()->where('type', 'recurring')->first();
        if (!$plan) {
            throw new Exception("{$product->name} has no price.");
        }
        $price = (float) ($plan->prices()->where('currency_code', $this->currency())->value('price') ?? 0);

        return DB::transaction(function () use ($user, $product, $plan, $price, $b) {
            $order = Order::create(['user_id' => $user->id, 'currency_code' => $this->currency()]);
            $service = Service::create([
                'order_id' => $order->id, 'product_id' => $product->id, 'plan_id' => $plan->id, 'quantity' => 1, 'price' => $price,
                'status' => Service::STATUS_ACTIVE, 'user_id' => $user->id, 'currency_code' => $this->currency(), 'expires_at' => \Carbon\Carbon::parse((string) $b['until']),
            ]);
            foreach (($b['size'] ?? []) ?: [] as $key => $value) {
                $opt = \App\Models\ConfigOption::whereNull('parent_id')->where('env_variable', $key)->whereHas('products', fn ($q) => $q->where('products.id', $product->id))->first();
                $child = $opt?->children()->where('env_variable', '<=', (string) $value)->orderByRaw('CAST(env_variable AS UNSIGNED) DESC')->first();
                if ($opt && $child) {
                    $service->configs()->create(['config_option_id' => $opt->id, 'config_value_id' => $child->id]);
                }
            }

            return ['service' => $service->id];
        });
    }

    /** Every account's credits (for gmAdmin's overview) */
    private function balances(): array
    {
        return Property::where('model_type', User::class)->where('key', 'gmadmin_uuid')->get()->mapWithKeys(fn ($p) => [
            $p->value => (float) (Credit::where('user_id', $p->model_id)->where('currency_code', $this->currency())->value('amount') ?? 0),
        ])->all();
    }
}

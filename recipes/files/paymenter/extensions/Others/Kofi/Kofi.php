<?php

namespace Paymenter\Extensions\Others\Kofi;

use App\Attributes\ExtensionMeta;
use App\Classes\Extension\Extension;
use App\Helpers\ExtensionHelper;
use App\Models\Credit;
use App\Models\Invoice;
use App\Models\Order;
use App\Models\Product;
use App\Models\Service;
use App\Models\User;
use Exception;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Route;
use Paymenter\Extensions\Others\Kofi\Models\KofiPayment;
use Paymenter\Extensions\Servers\GmAdmin\Config as GmAdmin;
use Paymenter\Extensions\Servers\GmAdmin\SignIn;

/**
 * Ko-fi: a payment on Ko-fi (a donation, a shop item, a membership) adds credits here. The account is found by
 * its email, its linked Discord or its account code (like GM-7K2Q) in the Ko-fi message, through gmAdmin.
 * A membership tier can give a tier while it runs. Payments it can't match wait in Ko-fi payments, where the admin
 * gives them to an account. Made by gmAdmin. MIT.
 */
#[ExtensionMeta(
    name: 'Ko-fi',
    description: 'Ko-fi payments add credits. Memberships can give a tier.',
    version: '1.0.0',
    author: 'gmAdmin',
    url: 'https://github.com/MightyX3N/gmAdmin',
)]
class Kofi extends Extension
{
    public function getConfig($values = []): array
    {
        $tiers = Product::whereHas('settings', fn ($q) => $q->where('key', 'what')->where('value', 'like', 'tier:%'))->pluck('name')->implode(', ');

        return [
            ['name' => 'notice', 'type' => 'placeholder', 'label' => 'Webhook: in Ko-fi → Settings → API → Webhook URL, put ' . url('/extensions/kofi/webhook')],
            ['name' => 'page_url', 'label' => 'Your Ko-fi page', 'type' => 'text', 'required' => false, 'description' => 'Like https://ko-fi.com/yourname: shown on the Credits page.'],
            ['name' => 'verification_token', 'label' => 'Verification token', 'type' => 'password', 'required' => true, 'encrypted' => true, 'description' => 'From Ko-fi → Settings → API.'],
            ['name' => 'find_by', 'label' => 'Find the account by', 'type' => 'select', 'default' => 'email,discord,code', 'required' => true, 'options' => [
                'email,discord,code' => 'Email, then linked Discord, then account code',
                'code,email,discord' => 'Account code, then email, then linked Discord',
                'email' => 'Email only',
            ]],
            ['name' => 'memberships', 'label' => 'Memberships', 'type' => 'textarea', 'required' => false,
                'description' => 'One per line: a Ko-fi membership tier, "=", and the tier it gives while it runs (' . ($tiers ?: 'none yet') . '). Like: Supporter = Tier 2'],
        ];
    }

    public function installed()
    {
        ExtensionHelper::runMigrations('extensions/Others/Kofi/database/migrations');
    }

    public function enabled($extension = null)
    {
        ExtensionHelper::runMigrations('extensions/Others/Kofi/database/migrations');
    }

    public function boot()
    {
        Route::post('/extensions/kofi/webhook', fn (Request $request) => $this->webhook($request))->name('extensions.kofi.webhook');
    }

    /** Ko-fi sends a form with "data": the payment as JSON */
    public function webhook(Request $request)
    {
        $data = json_decode((string) $request->input('data'), true);
        if (!is_array($data)) {
            return response('No data.', 400);
        }
        $token = (string) $this->config('verification_token');
        if ($token === '' || !hash_equals($token, (string) ($data['verification_token'] ?? ''))) {
            return response('Not from Ko-fi.', 401);
        }
        $id = (string) ($data['kofi_transaction_id'] ?? $data['message_id'] ?? '');
        if ($id === '' || KofiPayment::where('kofi_id', $id)->exists()) {
            // Ko-fi sends again when it doesn't hear back: the same payment counts once
            return response('OK');
        }
        $pay = KofiPayment::create([
            'kofi_id' => $id,
            'type' => (string) ($data['type'] ?? 'Donation'),
            'email' => $data['email'] ?? null,
            'from_name' => $data['from_name'] ?? null,
            'message' => $data['message'] ?? null,
            'amount' => (float) ($data['amount'] ?? 0),
            'currency' => strtoupper((string) ($data['currency'] ?? '')),
            'tier_name' => !empty($data['is_subscription_payment']) ? ($data['tier_name'] ?? null) : null,
            'status' => 'waiting',
        ]);
        try {
            $user = $this->findAccount($pay);
            if ($user) {
                $this->give($pay, $user, 'matched');
            } else {
                $pay->update(['note' => 'No account found.']);
            }
        } catch (Exception $e) {
            Log::warning('Ko-fi: ' . $e->getMessage());
            $pay->update(['note' => $e->getMessage()]);
        }

        return response('OK');
    }

    /** The account through gmAdmin (it knows linked Discord accounts and account codes) */
    private function findAccount(KofiPayment $pay): ?User
    {
        $res = Http::withToken((string) GmAdmin::get('api_key'))->acceptJson()->timeout(15)
            ->post(rtrim((string) GmAdmin::get('gmadmin_url'), '/') . '/api/application/billing/find', [
                'email' => $pay->email, 'text' => trim(($pay->message ?? '') . ' ' . ($pay->from_name ?? '')), 'order' => explode(',', (string) $this->config('find_by') ?: 'email,discord,code'),
            ]);
        if (!$res->successful() || !$res->json('uuid')) {
            return null;
        }

        return SignIn::userFor(['sub' => $res->json('uuid'), 'email' => $res->json('email'), 'preferred_username' => $res->json('name')]);
    }

    /** Adds the payment as credits (only in the billing currency), and a membership's tier */
    public function give(KofiPayment $pay, User $user, string $status): void
    {
        $currency = (string) config('settings.default_currency', 'USD');
        if ($pay->currency !== $currency) {
            $pay->update(['user_id' => $user->id, 'note' => "Paid in {$pay->currency}; credits are in {$currency}. Give it by hand."]);

            return;
        }
        DB::transaction(function () use ($pay, $user, $currency, $status) {
            $c = Credit::where('user_id', $user->id)->where('currency_code', $currency)->lockForUpdate()->first()
                ?? Credit::create(['user_id' => $user->id, 'currency_code' => $currency, 'amount' => 0]);
            $c->amount = round((float) $c->amount + (float) $pay->amount, 2);
            \Paymenter\Extensions\Servers\GmAdmin\Ledger::$what = 'Ko-fi' . ($pay->tier_name ? ' (' . $pay->tier_name . ')' : '');
            $c->save();
            $pay->update(['status' => $status, 'user_id' => $user->id, 'note' => null]);
        });
        if ($pay->tier_name) {
            $this->membership($user, $pay->tier_name);
        }
    }

    /** A membership gives its tier: one is ordered when they don't have it, and paid from the credits that just came */
    private function membership(User $user, string $kofiTier): void
    {
        $productName = null;
        foreach (preg_split('/\r?\n/', (string) $this->config('memberships')) as $line) {
            [$a, $b] = array_pad(array_map('trim', explode('=', $line, 2)), 2, '');
            if ($a !== '' && strcasecmp($a, $kofiTier) === 0) {
                $productName = $b;
            }
        }
        if (!$productName) {
            return;
        }
        $product = Product::where('name', $productName)->whereHas('settings', fn ($q) => $q->where('key', 'what')->where('value', 'like', 'tier:%'))->first();
        if (!$product) {
            return;
        }
        $currency = (string) config('settings.default_currency', 'USD');
        if (Service::where('user_id', $user->id)->where('product_id', $product->id)->whereIn('status', ['active', 'pending', 'suspended'])->exists()) {
            // renewals are invoiced by Paymenter and paid from the credits that keep coming
            return;
        }
        $plan = $product->plans()->where('billing_unit', 'month')->first() ?? $product->plans()->first();
        $price = (float) ($plan?->prices()->where('currency_code', $currency)->value('price') ?? 0);
        if (!$plan) {
            return;
        }
        DB::transaction(function () use ($user, $product, $plan, $price, $currency) {
            $order = Order::create(['user_id' => $user->id, 'currency_code' => $currency]);
            $service = Service::create(['order_id' => $order->id, 'product_id' => $product->id, 'plan_id' => $plan->id, 'quantity' => 1, 'price' => $price, 'status' => Service::STATUS_PENDING, 'user_id' => $user->id, 'currency_code' => $currency]);
            $invoice = Invoice::create(['user_id' => $user->id, 'currency_code' => $currency, 'due_at' => now(), 'status' => Invoice::STATUS_PENDING]);
            $invoice->items()->create(['description' => $product->name . ' (Ko-fi membership)', 'quantity' => 1, 'price' => $price, 'reference_type' => Service::class, 'reference_id' => $service->id]);
            $credit = Credit::where('user_id', $user->id)->where('currency_code', $currency)->lockForUpdate()->first();
            if ($credit && (float) $credit->amount >= $price) {
                $credit->amount = round((float) $credit->amount - $price, 2);
                \Paymenter\Extensions\Servers\GmAdmin\Ledger::$what = $product->name;
                $credit->save();
                ExtensionHelper::addPayment($invoice->id, null, amount: $price, isCreditTransaction: true);
            }
        });
    }
}

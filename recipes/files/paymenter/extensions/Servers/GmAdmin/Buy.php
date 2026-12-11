<?php

namespace Paymenter\Extensions\Servers\GmAdmin;

use App\Helpers\ExtensionHelper;
use App\Livewire\Component;
use App\Models\Gateway;
use App\Models\Invoice;
use App\Models\Order;
use App\Models\Product;
use App\Models\Service;
use App\Models\ServiceConfig;
use App\Models\ServiceUpgrade;
use App\Services\ServiceUpgrade\ServiceUpgradeService;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Session;
use Livewire\Attributes\Locked;
use Livewire\Attributes\Url;

/**
 * Buying or changing something from gmAdmin's Pricing on one page: how often, the size (sliders, per unit),
 * how to pay (credits, or one of Paymenter's ways to pay), and what it costs today. A tier or size someone has
 * already is changed (Paymenter works out what is left of the old one); anything else is bought.
 */
class Buy extends Component
{
    #[Url]
    public string $what = '';

    #[Locked]
    public ?int $productId = null;

    #[Locked]
    public ?int $changeId = null;

    public ?int $planId = null;

    public string $pay = 'credits';

    /** slider values: config option id => child id */
    public array $sizes = [];

    public function mount()
    {
        $product = Product::where('hidden', false)->whereHas('settings', fn ($q) => $q->where('key', 'what')->where('value', $this->what))->first();
        if (!$product) {
            return $this->redirect(url('/'), true);
        }
        $this->productId = $product->id;
        // a tier or a size they have already: changed, not bought again
        if (str_starts_with($this->what, 'tier:') || $this->what === 'units') {
            $poolIds = Product::whereHas('settings', fn ($q) => $q->where('key', 'what')->where(fn ($w) => $w->where('value', 'like', 'tier:%')->orWhere('value', 'units')))->pluck('id');
            $old = Service::where('user_id', Auth::id())->whereIn('product_id', $poolIds)->where('status', 'active')->first();
            if ($old) {
                if ($old->product_id === $product->id && $this->what !== 'units') {
                    return $this->redirect(route('services.show', $old), true);
                }
                $this->changeId = $old->id;
                $this->planId = $old->plan_id;
                foreach ($old->configs as $c) {
                    $this->sizes[$c->config_option_id] = $c->config_value_id;
                }
            }
        }
        $plans = $this->plans();
        if (!$this->planId || !$plans->contains('id', $this->planId)) {
            $this->planId = ($plans->firstWhere('billing_unit', 'month') ?? $plans->first())?->id;
        }
        foreach ($this->options() as $o) {
            $this->sizes[$o->id] ??= $o->children->first()?->id;
        }
        $this->pay = $this->balance() > 0 || count($this->gateways()) === 0 ? 'credits' : (string) ($this->gateways()[0]->id ?? 'credits');
    }

    private function product(): Product
    {
        return Product::with(['plans.prices'])->findOrFail($this->productId);
    }

    private function change(): ?Service
    {
        return $this->changeId ? Service::with(['plan', 'product', 'configs'])->find($this->changeId) : null;
    }

    private function currency(): string
    {
        return (string) config('settings.default_currency', 'USD');
    }

    /** the periods it can be paid for (a change keeps its period) */
    public function plans()
    {
        $plans = $this->product()->plans->filter(fn ($p) => $p->type === 'recurring' && $p->prices->firstWhere('currency_code', $this->currency()));
        if ($old = $this->change()) {
            $plans = $plans->filter(fn ($p) => $p->billing_unit === $old->plan->billing_unit && $p->billing_period === $old->plan->billing_period);
        }

        return $plans->values();
    }

    public function options()
    {
        return $this->product()->configOptions()->with('children.plans.prices')->get()->filter(fn ($o) => $o->type === 'slider');
    }

    public function gateways(): array
    {
        return ExtensionHelper::getCheckoutGateways(max(0.01, $this->total()), $this->currency(), 'checkout');
    }

    public function balance(): float
    {
        return (float) (Auth::user()->credits()->where('currency_code', $this->currency())->value('amount') ?? 0);
    }

    private function plan()
    {
        return $this->plans()->firstWhere('id', $this->planId);
    }

    private function priceOf($priceable, $plan): float
    {
        return (float) ($priceable->price(null, $plan->billing_period, $plan->billing_unit, $this->currency())->price ?? 0);
    }

    /** a full period of what is picked */
    public function periodPrice(): float
    {
        $plan = $this->plan();
        if (!$plan) {
            return 0;
        }
        $total = $this->priceOf($this->product(), $plan);
        foreach ($this->options() as $o) {
            $child = $o->children->firstWhere('id', $this->sizes[$o->id] ?? null);
            if ($child) {
                $total += $this->priceOf($child, $plan);
            }
        }

        return round($total, 2);
    }

    /** a change: the upgrade as Paymenter works it out (not saved) */
    private function draftUpgrade(): ?ServiceUpgrade
    {
        $old = $this->change();
        if (!$old) {
            return null;
        }
        $up = new ServiceUpgrade(['service_id' => $old->id, 'product_id' => $this->productId, 'plan_id' => $this->planId]);
        $up->setRelation('service', $old);
        $up->setRelation('product', $this->product());
        $configs = collect();
        foreach ($this->options() as $o) {
            if (isset($this->sizes[$o->id])) {
                $configs->push(new ServiceConfig(['config_option_id' => $o->id, 'config_value_id' => $this->sizes[$o->id]]));
            }
        }
        $up->setRelation('configs', $configs);

        return $up;
    }

    /** what is paid today */
    public function total(): float
    {
        $up = $this->draftUpgrade();

        return $up ? round((float) $up->calculatePrice()->price, 2) : $this->periodPrice();
    }

    /** the lines of "Today" */
    public function lines(): array
    {
        $old = $this->change();
        $name = $this->product()->name;
        if (!$old) {
            return [[$name . ($this->plan() ? '' : ''), $this->periodPrice()]];
        }
        $total = $this->total();
        $full = $this->periodPrice();
        $oldFull = (float) $old->price;
        $days = $old->expires_at ? max(0, now()->diffInDays($old->expires_at, false)) : 0;
        $periodDays = $old->expires_at ? max(1, $old->expires_at->copy()->sub($old->plan->billing_period . ' ' . $old->plan->billing_unit)->diffInDays($old->expires_at)) : 1;
        $leftOld = round(-$oldFull * $days / $periodDays, 2);

        return [[$name . ', rest of this ' . $old->plan->billing_unit, round($total - $leftOld, 2)], ["What's left of " . $old->product->name, $leftOld]];
    }

    public function buy()
    {
        $plan = $this->plan();
        if (!$plan) {
            return $this->notify('Pick how often to pay.', 'error');
        }
        $total = $this->total();
        if ($this->pay === 'credits' && $total > $this->balance()) {
            return $this->notify('Not enough credits: add some first, or pay another way.', 'error');
        }
        $gateway = $this->pay === 'credits' ? null : Gateway::find((int) $this->pay);
        if ($this->pay !== 'credits' && (!$gateway || !collect($this->gateways())->contains('id', $gateway->id))) {
            return $this->notify('Pick how to pay.', 'error');
        }
        $invoice = DB::transaction(function () use ($plan, $total) {
            $user = Auth::user();
            $old = $this->change();
            if ($old) {
                $old = Service::whereKey($old->id)->lockForUpdate()->first();
                $up = ServiceUpgrade::create(['service_id' => $old->id, 'product_id' => $this->productId, 'plan_id' => $plan->id]);
                foreach ($this->options() as $o) {
                    if (isset($this->sizes[$o->id])) {
                        $up->configs()->create(['config_option_id' => $o->id, 'config_value_id' => $this->sizes[$o->id]]);
                    }
                }
                $price = (float) $up->fresh()->calculatePrice()->price;
                if ($price <= 0) {
                    (new ServiceUpgradeService)->handle($up);
                    if ($price < 0 && config('settings.credits_on_downgrade', true)) {
                        $c = $user->credits()->firstOrCreate(['currency_code' => $old->currency_code], ['amount' => 0]);
                        $c->amount = round((float) $c->amount + abs($price), 2);
                        Ledger::$what = "What was left of {$old->product->name}";
                        $c->save();
                    }

                    return null;
                }
                $invoice = Invoice::create(['user_id' => $user->id, 'currency_code' => $old->currency_code, 'due_at' => now(), 'status' => Invoice::STATUS_PENDING]);
                $up->update(['invoice_id' => $invoice->id]);
                $invoice->items()->create(['description' => $old->product->name . ' → ' . $this->product()->name, 'price' => $price, 'quantity' => 1, 'reference_id' => $up->id, 'reference_type' => ServiceUpgrade::class]);

                return $invoice;
            }
            $order = Order::create(['user_id' => $user->id, 'currency_code' => $this->currency()]);
            $service = Service::create([
                'order_id' => $order->id, 'product_id' => $this->productId, 'plan_id' => $plan->id, 'quantity' => 1, 'price' => $this->periodPrice(),
                'status' => Service::STATUS_PENDING, 'user_id' => $user->id, 'currency_code' => $this->currency(),
            ]);
            foreach ($this->options() as $o) {
                if (isset($this->sizes[$o->id])) {
                    $service->configs()->create(['config_option_id' => $o->id, 'config_value_id' => $this->sizes[$o->id]]);
                }
            }
            $invoice = Invoice::create(['user_id' => $user->id, 'currency_code' => $this->currency(), 'due_at' => now(), 'status' => Invoice::STATUS_PENDING]);
            $invoice->items()->create(['description' => $this->product()->name, 'price' => $total, 'quantity' => 1, 'reference_id' => $service->id, 'reference_type' => Service::class]);

            return $invoice;
        });
        $back = rtrim((string) Config::get('panel_url'), '/') . '/account/billing';
        if (!$invoice) {
            $this->notify('Changed.', 'success', true);

            return $this->redirect($back);
        }
        if ($total <= 0) {
            ExtensionHelper::addPayment($invoice->id, null, amount: 0);

            return $this->redirect($back);
        }
        if ($this->pay === 'credits') {
            DB::transaction(function () use ($invoice, $total) {
                $c = Auth::user()->credits()->where('currency_code', $invoice->currency_code)->lockForUpdate()->first();
                if (!$c || (float) $c->amount < $total) {
                    throw new \App\Exceptions\DisplayException('Not enough credits.');
                }
                $c->amount = round((float) $c->amount - $total, 2);
                Ledger::$what = $invoice->items()->value('description');
                $c->save();
                ExtensionHelper::addPayment($invoice->id, null, amount: $total, isCreditTransaction: true);
            });
            $this->notify('Paid. Your pool is changed.', 'success', true);

            return $this->redirect($back);
        }
        Session::put(['gateway' => $gateway->id]);
        $pay = ExtensionHelper::pay($gateway, $invoice->fresh());
        if (is_string($pay)) {
            return $this->redirect($pay);
        }

        return $this->redirect(route('invoices.show', $invoice) . '?gateway=' . $gateway->id . '&pay', true);
    }

    public function render()
    {
        return view('gmadmin::buy', [
            'product' => $this->product(),
            'old' => $this->change(),
            'plans' => $this->plans(),
            'options' => $this->options(),
            'gateways' => $this->gateways(),
            'balance' => $this->balance(),
            'lines' => $this->lines(),
            'total' => $this->total(),
            'period' => $this->periodPrice(),
            'currency' => $this->currency(),
            'rate' => (float) config('settings.gmadmin_rate', 100),
        ])->layoutData(['title' => ($this->changeId ? 'Change to ' : 'Get ') . $this->product()->name]);
    }
}

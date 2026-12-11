<?php

namespace Paymenter\Extensions\Servers\GmAdmin;

use App\Models\Category;
use App\Models\ConfigOption;
use App\Models\Currency;
use App\Models\Product;
use App\Models\ProductUpgrade;
use Exception;
use Illuminate\Support\Facades\DB;

/**
 * Keeps Paymenter's products in step with gmAdmin's Pricing: the tiers of the upgrade path (or one "Bigger pool"
 * product with sliders when it is priced per unit), the node classes with a price, and the hidden products gmAdmin
 * bills at its own price (test pools, pools the host gives). Prices in gmAdmin are credits; here they are money:
 * credits / rate. A product that is gone from Pricing is hidden (what people have keeps running).
 */
class Sync
{
    private const PERIODS = ['hour', 'day', 'week', 'month', 'year'];

    public static function run(array $p): array
    {
        $server = Config::server();
        if (!$server) {
            throw new Exception('The gmAdmin server is missing in Paymenter.');
        }
        $currency = strtoupper((string) ($p['currency'] ?? config('settings.default_currency', 'USD')));
        $rate = (float) ($p['rate'] ?? 100);
        if ($rate <= 0) {
            throw new Exception('Credits for 1 must be more than 0.');
        }
        $money = fn ($credits) => round(((float) $credits) / $rate, 2);
        // the smallest top-up and the most someone can have, in money
        $p['credits_minimum'] = isset($p['minTopUp']) ? max(0.01, round($p['minTopUp'] / $rate, 2)) : null;

        return DB::transaction(function () use ($p, $server, $currency, $money) {
            if (!Currency::where('code', $currency)->exists()) {
                Currency::create(['code' => $currency, 'name' => $currency, 'prefix' => '', 'suffix' => ' ' . $currency, 'format' => '1,000.00']);
            }
            $pool = self::category('your-pool', 'Your pool', 'The size of your pool: RAM, storage, servers and apps.', 1);
            $classes = self::category('node-classes', 'Node classes', 'Faster or other machines for your servers.', 2);
            $seen = [];
            $tierIds = [];
            $mode = $p['mode'] ?? 'tiers';
            if ($mode === 'tiers') {
                foreach (array_values($p['tiers'] ?? []) as $i => $t) {
                    if (!empty($t['first']) || empty($t['prices'])) {
                        continue;
                    }
                    $prod = self::product($pool, $server->id, 'tier:' . $t['id'], 'tier-' . $t['id'], $t['name'], $t['description'] ?? '', $i, false);
                    self::plans($prod, $t['prices'], $currency, $money);
                    $seen[] = $prod->id;
                    $tierIds[] = $prod->id;
                }
                // any tier can be changed into any other (Paymenter works out what is left of the old one)
                ProductUpgrade::whereIn('product_id', $tierIds)->delete();
                foreach ($tierIds as $a) {
                    foreach ($tierIds as $b) {
                        if ($a !== $b) {
                            ProductUpgrade::create(['product_id' => $a, 'upgrade_id' => $b]);
                        }
                    }
                }
            } else {
                $u = $p['units'] ?? [];
                $prod = self::product($pool, $server->id, 'units', 'bigger-pool', 'Bigger pool', 'Pick the size of your pool. You pay for what is above the free pool.', 0, false);
                $period = in_array($u['period'] ?? 'month', self::PERIODS) ? $u['period'] : 'month';
                self::plans($prod, [$period => 0], $currency, $money);
                self::sliders($prod, $u, $period, $currency, $money);
                $seen[] = $prod->id;
            }
            foreach (array_values($p['classes'] ?? []) as $i => $c) {
                if (empty($c['prices'])) {
                    continue;
                }
                $prod = self::product($classes, $server->id, 'class:' . $c['id'], 'class-' . $c['id'], $c['name'] . ' nodes', $c['description'] ?? '', $i, false);
                self::plans($prod, $c['prices'], $currency, $money);
                $seen[] = $prod->id;
            }
            // billed by gmAdmin at its own price, never in the store
            foreach ([['test', 'test-pool', 'Test pool']] as [$what, $slug, $name]) {
                $prod = self::product($pool, $server->id, $what, $slug, $name, '', 90, true);
                $seen[] = $prod->id;
            }
            Product::where('server_id', $server->id)->whereNotIn('id', $seen)->update(['hidden' => true]);
            foreach (['credits_enabled' => '1', 'credits_auto_use' => '1', 'default_currency' => $currency, 'gmadmin_rate' => (string) ($p['rate'] ?? 100)] as $k => $v) {
                \App\Models\Setting::updateOrCreate(['key' => $k, 'settingable_type' => null], ['value' => $v]);
            }
            if ($p['credits_minimum']) {
                \App\Models\Setting::updateOrCreate(['key' => 'credits_minimum_deposit', 'settingable_type' => null], ['value' => (string) $p['credits_minimum']]);
            }
            \Illuminate\Support\Facades\Cache::forget('settings');

            return ['products' => count($seen)];
        });
    }

    private static function category(string $slug, string $name, string $description, int $sort): Category
    {
        $c = Category::where('slug', $slug)->first() ?? new Category(['slug' => $slug]);
        $c->fill(['name' => $name, 'description' => $description, 'sort' => $sort]);
        $c->save();

        return $c;
    }

    private static function product(Category $cat, int $serverId, string $what, string $slug, string $name, string $description, int $sort, bool $hidden): Product
    {
        $prod = Product::where('server_id', $serverId)->whereHas('settings', fn ($q) => $q->where('key', 'what')->where('value', $what))->first()
            ?? new Product(['slug' => $slug]);
        $prod->fill(['category_id' => $cat->id, 'name' => $name, 'description' => $description, 'sort' => min(250, $sort), 'hidden' => $hidden, 'server_id' => $serverId, 'allow_quantity' => 'disabled']);
        $prod->save();
        $prod->settings()->updateOrCreate(['key' => 'what'], ['value' => $what, 'type' => 'string']);

        return $prod;
    }

    /** One recurring plan per period gmAdmin offers it for; plans no longer offered go (what people have keeps its own) */
    private static function plans($priceable, array $prices, string $currency, callable $money): void
    {
        $keep = [];
        foreach ($prices as $period => $credits) {
            if (!in_array($period, self::PERIODS, true) || $credits === null) {
                continue;
            }
            $plan = $priceable->plans()->where('type', 'recurring')->where('billing_unit', $period)->where('billing_period', 1)->first()
                ?? $priceable->plans()->create(['type' => 'recurring', 'billing_unit' => $period, 'billing_period' => 1]);
            $plan->update(['name' => ucfirst($period === 'day' ? 'daily' : ($period === 'hour' ? 'hourly' : $period . 'ly')), 'sort' => array_search($period, self::PERIODS)]);
            $plan->prices()->updateOrCreate(['currency_code' => $currency], ['price' => $money($credits), 'setup_fee' => 0]);
            $plan->prices()->where('currency_code', '!=', $currency)->delete();
            $keep[] = $plan->id;
        }
        $old = $priceable->plans()->whereNotIn('id', $keep)->get();
        foreach ($old as $plan) {
            // still used by what someone has: kept, but no longer offered (no price)
            if (\App\Models\Service::where('plan_id', $plan->id)->exists()) {
                $plan->prices()->delete();
            } else {
                $plan->prices()->delete();
                $plan->delete();
            }
        }
    }

    /** "Bigger pool": a slider for each part, from the free pool to the biggest, each step priced */
    private static function sliders(Product $prod, array $u, string $period, string $currency, callable $money): void
    {
        $free = $u['free'] ?? [];
        $max = $u['max'] ?? [];
        $price = $u['prices'] ?? [];
        $parts = [
            ['memory', 'RAM', 1024, fn ($v) => ($v / 1024) . ' GB', fn ($over) => $over / 1024 * ($price['memory'] ?? 0)],
            ['disk', 'Storage', 1024, fn ($v) => ($v / 1024) . ' GB', fn ($over) => $over / 1024 * ($price['disk'] ?? 0)],
            ['servers', 'Servers and apps', 1, fn ($v) => (string) $v, fn ($over) => $over * ($price['server'] ?? 0)],
            ['cpu', 'CPU', 100, fn ($v) => ($v / 100) . ' cores', fn ($over) => $over / 100 * ($price['cpu'] ?? 0)],
            ['ports', 'Ports', 1, fn ($v) => (string) $v, fn ($over) => $over * ($price['port'] ?? 0)],
        ];
        $ids = [];
        foreach ($parts as $i => [$key, $label, $step, $text, $cost]) {
            $lo = (int) ($free[$key] ?? 0);
            $hi = (int) ($max[$key] ?? $lo);
            if ($hi <= $lo) {
                continue;
            }
            $opt = ConfigOption::whereNull('parent_id')->where('env_variable', $key)->whereHas('products', fn ($q) => $q->where('products.id', $prod->id))->first()
                ?? ConfigOption::create(['name' => $label, 'env_variable' => $key, 'type' => 'slider', 'sort' => $i, 'hidden' => false, 'upgradable' => true]);
            $opt->update(['name' => $label, 'type' => 'slider', 'sort' => $i, 'upgradable' => true]);
            $opt->products()->syncWithoutDetaching([$prod->id]);
            $ids[] = $opt->id;
            $keep = [];
            // at most 64 steps on a slider
            $stepBy = max($step, (int) (ceil(($hi - $lo) / $step / 64) * $step));
            $n = 0;
            for ($v = $lo; $v <= $hi; $v += $stepBy) {
                $child = $opt->children()->where('env_variable', (string) $v)->first()
                    ?? ConfigOption::create(['parent_id' => $opt->id, 'name' => $text($v), 'env_variable' => (string) $v, 'type' => 'slider', 'hidden' => false, 'upgradable' => true]);
                $child->update(['name' => $text($v), 'sort' => min(250, $n++)]);
                self::plans($child, [$period => $cost($v - $lo) * 1.0], $currency, $money);
                $keep[] = $child->id;
            }
            $opt->children()->whereNotIn('id', $keep)->get()->each(fn ($c) => \App\Models\ServiceConfig::where('config_value_id', $c->id)->exists() ? $c->update(['hidden' => true]) : $c->delete());
        }
        ConfigOption::whereNull('parent_id')->whereHas('products', fn ($q) => $q->where('products.id', $prod->id))->whereNotIn('id', $ids)->update(['hidden' => true]);
    }
}

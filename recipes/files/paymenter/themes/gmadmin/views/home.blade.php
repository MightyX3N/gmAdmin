{{-- The store: the pool's tiers (or a bigger pool), node classes, and credits --}}
@php
    use App\Models\Product;
    use App\Models\Service;
    $what = fn ($p) => $p->settings->firstWhere('key', 'what')?->value;
    $products = Product::where('hidden', false)->whereNotNull('server_id')->with(['settings', 'plans.prices', 'category'])->orderBy('sort')->get();
    $pool = $products->filter(fn ($p) => str_starts_with((string) $what($p), 'tier:') || $what($p) === 'units');
    $classes = $products->filter(fn ($p) => str_starts_with((string) $what($p), 'class:'));
    $mine = Auth::check() ? Service::where('user_id', Auth::id())->whereIn('status', ['active', 'suspended', 'pending'])->get()->keyBy('product_id') : collect();
    $currency = config('settings.default_currency');
    $rate = (float) config('settings.gmadmin_rate', 100);
    $unitWord = ['hour' => 'an hour', 'day' => 'a day', 'week' => 'a week', 'month' => 'a month', 'year' => 'a year'];
    $priceOf = function ($p) use ($currency) {
        $plans = $p->plans->filter(fn ($pl) => $pl->prices->firstWhere('currency_code', $currency));
        return $plans->firstWhere('billing_unit', 'month') ?? $plans->first();
    };
    $money = fn ($v) => (fmod((float) $v, 1) == 0 ? number_format((float) $v, 0) : number_format((float) $v, 2)) . ' ' . $currency;
    $balance = Auth::check() ? (float) (Auth::user()->credits()->where('currency_code', $currency)->value('amount') ?? 0) : 0;
@endphp
<div class="max-w-[1100px] mx-auto px-6 py-6 flex flex-col gap-5">
    <x-gm.heading title="Store" sub="Your pool's tier and node classes." />
    @if ($pool->isNotEmpty())
    <x-gm.card title="Your pool">
        <div class="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))]">
            @foreach ($pool as $p)
            @php $plan = $priceOf($p); $price = $plan?->prices->firstWhere('currency_code', $currency)?->price; $have = $mine->get($p->id); @endphp
            <div class="bg-background-secondary border rounded-xl p-4 flex flex-col gap-2 {{ $have ? 'border-primary' : 'border-neutral' }}">
                <div class="flex gap-2 items-center"><b class="flex-1 text-[17px]">{{ $p->name }}</b>
                    @if ($have)<span class="rounded-full px-2 py-0.5 text-xs font-semibold bg-blue-950 text-blue-200">Yours now</span>@endif
                </div>
                <span class="text-sm">{{ $p->description }}</span>
                @if ($price !== null && $what($p) !== 'units')
                <span class="text-[22px] font-bold">{{ $money($price) }}</span>
                <span class="text-xs text-muted">{{ $unitWord[$plan->billing_unit] ?? '' }} · {{ round($price * $rate) }} credits</span>
                @endif
                @if ($have)
                <x-gm.btn :href="route('services.show', $have)">{{ $have->expires_at ? 'Renews ' . $have->expires_at->format('j M') : 'Yours' }}</x-gm.btn>
                @else
                <x-gm.btn primary :href="url('/gmadmin/buy?what=' . urlencode($what($p)))">{{ $mine->keys()->intersect($pool->pluck('id'))->isNotEmpty() ? 'Change to this' : ($what($p) === 'units' ? 'Pick a size' : 'Upgrade') }}</x-gm.btn>
                @endif
            </div>
            @endforeach
        </div>
    </x-gm.card>
    @endif
    @if ($classes->isNotEmpty())
    <x-gm.card title="Node classes">
        @foreach ($classes as $p)
        @php $plan = $priceOf($p); $price = $plan?->prices->firstWhere('currency_code', $currency)?->price; $have = $mine->get($p->id); @endphp
        <div class="bg-background-secondary border border-neutral rounded-xl p-4 flex gap-3 items-center flex-wrap">
            <div class="flex-1 min-w-[200px]"><b>{{ $p->name }}</b><div class="text-sm text-muted">{{ $p->description }}</div></div>
            @if ($price !== null)<b>{{ $money($price) }} {{ $unitWord[$plan->billing_unit] ?? '' }}</b>@endif
            @if ($have)
            <x-gm.btn :href="route('services.show', $have)">Yours</x-gm.btn>
            @else
            <x-gm.btn :href="url('/gmadmin/buy?what=' . urlencode($what($p)))">Get it</x-gm.btn>
            @endif
        </div>
        @endforeach
    </x-gm.card>
    @endif
    @if (config('settings.credits_enabled'))
    <x-gm.card title="Credits">
        <div class="flex gap-3 items-center flex-wrap">
            <span class="text-sm flex-1">You have {{ number_format(round($balance * $rate)) }} credits ({{ $money($balance) }}).</span>
            <x-gm.btn :href="route('account.credits')" wire:navigate>Add credits</x-gm.btn>
        </div>
    </x-gm.card>
    @endif
    @if ($pool->isEmpty() && $classes->isEmpty())
    <x-gm.card><span class="text-sm text-muted">Nothing to buy yet.</span></x-gm.card>
    @endif
    {!! hook('pages.home') !!}
</div>

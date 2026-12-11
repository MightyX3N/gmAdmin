{{-- One page to buy or change something: how often, the size, how to pay, and what it costs today --}}
@php
    $money = fn ($v) => ($v < 0 ? '−' : '') . (fmod(abs((float) $v), 1) == 0 ? number_format(abs((float) $v), 0) : number_format(abs((float) $v), 2)) . ' ' . $currency;
    $unitWord = ['hour' => 'Hour', 'day' => 'Day', 'week' => 'Week', 'month' => 'Month', 'year' => 'Year'];
    $plan = $plans->firstWhere('id', $planId);
    $verb = $old ? ($product->id === $old->product_id ? 'Change' : 'Change to') : (str_starts_with($what, 'tier:') ? 'Upgrade to' : 'Get');
@endphp
<div class="max-w-[1100px] mx-auto px-6 py-6">
    <div class="flex gap-4 flex-wrap items-start">
        <section class="bg-background-secondary border border-neutral rounded-xl p-4 flex flex-col gap-3 flex-[2_1_380px] min-w-0">
            <h1 class="m-0 text-lg font-semibold">{{ $verb }} {{ $product->name }}</h1>
            @if ($product->description)<span class="text-sm">{{ $product->description }}</span>@endif
            <div class="flex flex-col gap-1.5">
                <label for="gm-plan" class="text-sm font-medium">Every</label>
                <select id="gm-plan" wire:model.live="planId" @disabled($old) class="min-h-10 rounded-lg border border-neutral bg-background px-3 text-sm">
                    @foreach ($plans as $p)
                    <option value="{{ $p->id }}">{{ $unitWord[$p->billing_unit] ?? $p->billing_unit }} · {{ $money($p->prices->firstWhere('currency_code', $currency)?->price ?? 0) }}</option>
                    @endforeach
                </select>
                @if ($old)<span class="text-xs text-muted">The same as what you have now.</span>@endif
            </div>
            @foreach ($options as $o)
            @php $kids = $o->children->values(); $i = max(0, $kids->search(fn ($k) => $k->id == ($sizes[$o->id] ?? null))); @endphp
            <div class="flex flex-col gap-1.5" x-data="{ i: {{ $i }}, ids: @js($kids->pluck('id')), names: @js($kids->pluck('name')) }">
                <div class="flex text-sm"><label for="gm-o{{ $o->id }}" class="font-medium flex-1">{{ $o->name }}</label><b x-text="names[i]">{{ $kids[$i]->name ?? '' }}</b></div>
                <input id="gm-o{{ $o->id }}" type="range" min="0" max="{{ max(0, $kids->count() - 1) }}" step="1" x-model.number="i" @change="$wire.set('sizes.{{ $o->id }}', ids[i])" class="w-full accent-primary" />
            </div>
            @endforeach
            <b class="text-sm">Pay with</b>
            <div class="flex flex-col gap-2" role="radiogroup" aria-label="Pay with">
                <label class="flex gap-3 items-start rounded-lg border p-3 cursor-pointer {{ $pay === 'credits' ? 'border-amber-500' : 'border-neutral' }}">
                    <input type="radio" wire:model.live="pay" value="credits" class="mt-1 accent-primary" />
                    <span class="flex flex-col"><b class="text-sm">Credits</b><span class="text-xs text-muted">You have {{ number_format(round($balance * $rate)) }} ({{ $money($balance) }}).</span></span>
                </label>
                @foreach ($gateways as $g)
                <label class="flex gap-3 items-start rounded-lg border p-3 cursor-pointer {{ $pay == $g->id ? 'border-amber-500' : 'border-neutral' }}">
                    <input type="radio" wire:model.live="pay" value="{{ $g->id }}" class="mt-1 accent-primary" />
                    <span class="flex flex-col"><b class="text-sm">{{ $g->name }}</b>
                        @if (\App\Helpers\ExtensionHelper::hasFunction($g, 'supportsBillingAgreements'))<span class="text-xs text-muted">Can be saved, to renew by itself.</span>@endif</span>
                </label>
                @endforeach
            </div>
        </section>
        <section class="bg-background-secondary border border-neutral rounded-xl p-4 flex flex-col gap-2 flex-[1_1_260px] min-w-0">
            <b>Today</b>
            @foreach ($lines as [$label, $amount])
            <div class="text-sm flex gap-2 {{ $loop->index ? 'text-muted' : '' }}"><span class="flex-1">{{ $label }}</span><span>{{ $money($amount) }}</span></div>
            @endforeach
            <hr class="border-0 border-t border-neutral w-full my-1" />
            <div class="flex font-bold"><span class="flex-1">To pay</span><span>{{ $money(max(0, $total)) }}</span></div>
            @if ($total < 0)<span class="text-xs text-muted">{{ $money(-$total) }} comes back as credits.</span>@endif
            @if ($plan)
            <span class="text-xs text-muted">Then {{ $money($period) }} each {{ strtolower($unitWord[$plan->billing_unit] ?? $plan->billing_unit) }}@if($old && $old->expires_at) from {{ $old->expires_at->format('j M') }}@endif.</span>
            @endif
            <button type="button" wire:click="buy" wire:loading.attr="disabled" class="inline-flex items-center justify-center gap-2 min-h-11 px-4 rounded-lg text-sm font-semibold bg-primary text-white hover:bg-primary/90 disabled:opacity-60">
                <span wire:loading.remove wire:target="buy">{{ $total > 0 ? 'Pay and ' . ($old || str_starts_with($what, 'tier:') ? 'upgrade' : 'get it') : 'Change' }}</span>
                <span wire:loading wire:target="buy">Working…</span>
            </button>
            <span class="text-xs text-muted">Your pool changes as soon as it is paid.</span>
        </section>
    </div>
</div>

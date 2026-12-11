{{-- What you have: what renews, how it is paid, and what is saved for paying --}}
@php
    $currency = config('settings.default_currency');
    $unitWord = ['hour' => 'an hour', 'day' => 'a day', 'week' => 'a week', 'month' => 'a month', 'year' => 'a year'];
    $money = fn ($v, $c) => (fmod((float) $v, 1) == 0 ? number_format((float) $v, 0) : number_format((float) $v, 2)) . ' ' . $c;
    $agreements = class_exists(\App\Models\BillingAgreement::class) ? \App\Models\BillingAgreement::where('user_id', Auth::id())->get() : collect();
@endphp
<div class="max-w-[1100px] mx-auto px-6 py-6 flex flex-col gap-5">
    <x-gm.heading title="What you have" sub="What renews, and how it is paid." />
    <x-gm.card title="Renews">
        @if ($services->isEmpty())
        <span class="text-sm text-muted">Nothing yet. <a href="{{ url('/') }}" wire:navigate class="underline">The store</a></span>
        @else
        <div class="overflow-x-auto">
            <table class="w-full text-sm">
                <thead><tr class="text-left text-muted"><th class="py-2 pr-3 font-medium">What</th><th class="py-2 pr-3 font-medium">Price</th><th class="py-2 pr-3 font-medium">Paid with</th><th class="py-2 pr-3 font-medium">Next</th><th></th></tr></thead>
                <tbody>
                    @foreach ($services as $s)
                    @php
                        $paidWith = $s->billing_agreement_id ? ($s->billingAgreement?->name ?? 'Saved') : (config('settings.credits_auto_use') ? 'Credits' : '');
                        $recurring = $s->plan?->type === 'recurring';
                    @endphp
                    <tr class="border-t border-neutral">
                        <td class="py-2 pr-3"><b>{{ $s->label }}</b>@if($s->status !== 'active') <span class="ml-1 rounded-full px-2 py-0.5 text-xs font-semibold {{ $s->status === 'pending' ? 'bg-amber-950 text-amber-300' : 'bg-neutral text-muted' }}">{{ ['pending' => 'Not paid yet', 'suspended' => 'Stopped: not paid', 'cancelled' => 'Ended'][$s->status] ?? $s->status }}</span>@endif</td>
                        <td class="py-2 pr-3">{{ $money($s->price, $s->currency_code) }} {{ $recurring ? ($unitWord[$s->plan->billing_unit] ?? '') : 'once' }}</td>
                        <td class="py-2 pr-3">{{ $s->status === 'pending' ? '' : $paidWith }}</td>
                        <td class="py-2 pr-3">{{ $s->expires_at ? $s->expires_at->format('j M') : '' }}</td>
                        <td class="py-2"><x-gm.btn :href="route('services.show', $s)" wire:navigate>{{ $s->status === 'pending' ? 'Pay' : 'Change' }}</x-gm.btn></td>
                    </tr>
                    @endforeach
                </tbody>
            </table>
        </div>
        <p class="text-xs text-muted m-0">Change: another payment method, renew by itself or not, or stop at the end of the period.</p>
        {{ $services->links() }}
        @endif
    </x-gm.card>
    <x-gm.card title="Saved">
        <div class="flex gap-3 items-center flex-wrap">
            <span class="text-sm flex-1">{{ $agreements->isEmpty() ? 'No card or PayPal saved.' : $agreements->pluck('name')->implode(' · ') }}</span>
            <x-gm.btn :href="route('account.payment-methods')" wire:navigate>Manage</x-gm.btn>
        </div>
    </x-gm.card>
</div>

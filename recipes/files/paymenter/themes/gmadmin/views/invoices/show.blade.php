{{-- One invoice: its lines, how it was paid (or Pay), and all the account's invoices under it --}}
@php
    $rate = (float) config('settings.gmadmin_rate', 100);
    $money = fn ($v, $c) => (fmod((float) $v, 1) == 0 ? number_format((float) $v, 0) : number_format((float) $v, 2)) . ' ' . $c;
    $c = $invoice->currency_code;
    $number = $invoice->number ?: $invoice->id;
    $paidCredits = $invoice->transactions->where('is_credit_transaction', true)->where('status', \App\Enums\InvoiceTransactionStatus::Succeeded)->sum('amount');
    $paidOther = $invoice->transactions->where('is_credit_transaction', false)->where('status', \App\Enums\InvoiceTransactionStatus::Succeeded);
    $processing = $checkPayment || $invoice->transactions->where('status', \App\Enums\InvoiceTransactionStatus::Processing)->where('created_at', '>=', now()->subDay())->count() > 0;
    $tag = fn ($status) => match ($status) {
        'paid' => '<span class="rounded-full px-2.5 py-0.5 text-xs font-semibold bg-green-950 text-green-300">Paid</span>',
        'cancelled' => '<span class="rounded-full px-2.5 py-0.5 text-xs font-semibold bg-neutral text-muted">Cancelled</span>',
        default => '<span class="rounded-full px-2.5 py-0.5 text-xs font-semibold bg-amber-950 text-amber-300">Open</span>',
    };
    $what = fn ($inv) => $inv->items->pluck('description')->map(fn ($d) => \Illuminate\Support\Str::before($d, ' · '))->unique()->implode(', ');
    $all = Auth::user()->invoices()->with('items')->orderBy('id', 'desc')->limit(20)->get();
@endphp
<div class="max-w-[1100px] mx-auto px-6 py-6 flex flex-col gap-5" @if ($checkPayment) wire:poll.5s="checkPaymentStatus" @endif>
    @if ($this->pay || $showPayModal)
    @include('invoices.partials.payment-modal')
    @endif

    <x-gm.heading :title="'Invoice #' . $number" :sub="$invoice->created_at->format('j M') . ' · ' . config('app.name')">
        <span class="self-center">{!! $tag($invoice->status) !!}</span>
        <x-gm.btn wire:click="downloadPDF" wire:loading.attr="disabled" wire:target="downloadPDF">Download PDF</x-gm.btn>
    </x-gm.heading>

    <x-gm.card title="Lines">
        <div class="overflow-x-auto">
            <table class="w-full text-sm">
                <thead><tr class="text-left text-muted"><th class="py-2 pr-3 font-medium">What</th><th class="py-2 font-medium text-right">Amount</th></tr></thead>
                <tbody>
                    @foreach ($invoice->items as $item)
                    <tr class="border-t border-neutral">
                        <td class="py-2 pr-3">{{ $item->description }}@if ($item->quantity > 1) × {{ $item->quantity }}@endif</td>
                        <td class="py-2 text-right whitespace-nowrap">{{ $item->total() < 0 ? "−" : "" }}{{ $money(abs($item->total()), $c) }}</td>
                    </tr>
                    @endforeach
                    @if ($invoice->formattedItemsTotal->tax > 0)
                    <tr class="border-t border-neutral"><td class="py-2 pr-3">{{ $invoice->tax->name }} ({{ $invoice->tax->rate }}%)</td><td class="py-2 text-right">{{ $money($invoice->formattedItemsTotal->tax, $c) }}</td></tr>
                    @endif
                </tbody>
            </table>
        </div>
        <div class="flex font-bold"><span class="flex-1">Total</span><span>{{ $money($invoice->total, $c) }}</span></div>
        @if ($invoice->status === 'paid')
        <span class="text-xs text-muted">Paid with
            @if ($paidCredits > 0)credits ({{ number_format(round($paidCredits * $rate)) }})@endif{{ $paidCredits > 0 && $paidOther->isNotEmpty() ? ' and ' : '' }}{{ $paidOther->map(fn ($t) => $t->gateway?->name)->filter()->unique()->implode(', ') }}.
        </span>
        @elseif ($invoice->status === 'pending')
            @if ($processing)
            <span class="text-sm text-amber-300 flex items-center gap-2">Paying… <x-ri-loader-5-fill class="size-4 animate-spin" /></span>
            @else
            <div class="flex items-center gap-3 flex-wrap">
                <span class="text-sm flex-1">{{ $money($invoice->remaining, $c) }} to pay.</span>
                <x-gm.btn primary wire:click="$set('showPayModal', true)" wire:loading.attr="disabled">Pay</x-gm.btn>
            </div>
            @endif
        @endif
    </x-gm.card>

    <x-gm.card title="All invoices">
        <div class="overflow-x-auto">
            <table class="w-full text-sm">
                <thead><tr class="text-left text-muted"><th class="py-2 pr-3 font-medium">#</th><th class="py-2 pr-3 font-medium">Date</th><th class="py-2 pr-3 font-medium">For</th><th class="py-2 pr-3 font-medium">Amount</th><th class="py-2 font-medium">Status</th></tr></thead>
                <tbody>
                    @foreach ($all as $inv)
                    <tr class="border-t border-neutral {{ $inv->id === $invoice->id ? 'bg-neutral/30' : '' }}">
                        <td class="py-2 pr-3"><a href="{{ route('invoices.show', $inv) }}" wire:navigate class="underline">{{ $inv->number ?: $inv->id }}</a></td>
                        <td class="py-2 pr-3 whitespace-nowrap">{{ $inv->created_at->format('j M') }}</td>
                        <td class="py-2 pr-3">{{ $what($inv) }}</td>
                        <td class="py-2 pr-3 whitespace-nowrap">{{ $money($inv->total, $inv->currency_code) }}</td>
                        <td class="py-2">{!! $tag($inv->status) !!}</td>
                    </tr>
                    @endforeach
                </tbody>
            </table>
        </div>
    </x-gm.card>
</div>

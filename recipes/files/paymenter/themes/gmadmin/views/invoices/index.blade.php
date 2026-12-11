{{-- All invoices (the same list as under one invoice) --}}
@php
    $money = fn ($v, $c) => (fmod((float) $v, 1) == 0 ? number_format((float) $v, 0) : number_format((float) $v, 2)) . ' ' . $c;
    $tag = fn ($status) => match ($status) {
        'paid' => '<span class="rounded-full px-2.5 py-0.5 text-xs font-semibold bg-green-950 text-green-300">Paid</span>',
        'cancelled' => '<span class="rounded-full px-2.5 py-0.5 text-xs font-semibold bg-neutral text-muted">Cancelled</span>',
        default => '<span class="rounded-full px-2.5 py-0.5 text-xs font-semibold bg-amber-950 text-amber-300">Open</span>',
    };
    $what = fn ($inv) => $inv->items->pluck('description')->map(fn ($d) => \Illuminate\Support\Str::before($d, ' · '))->unique()->implode(', ');
@endphp
<div class="max-w-[1100px] mx-auto px-6 py-6 flex flex-col gap-5">
    <x-gm.heading title="Invoices" sub="What was paid, and what is still open." />
    <x-gm.card title="All invoices">
        @if ($invoices->isEmpty())
        <span class="text-sm text-muted">No invoices yet.</span>
        @else
        <div class="overflow-x-auto">
            <table class="w-full text-sm">
                <thead><tr class="text-left text-muted"><th class="py-2 pr-3 font-medium">#</th><th class="py-2 pr-3 font-medium">Date</th><th class="py-2 pr-3 font-medium">For</th><th class="py-2 pr-3 font-medium">Amount</th><th class="py-2 font-medium">Status</th></tr></thead>
                <tbody>
                    @foreach ($invoices as $inv)
                    <tr class="border-t border-neutral">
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
        {{ $invoices->links() }}
        @endif
    </x-gm.card>
</div>

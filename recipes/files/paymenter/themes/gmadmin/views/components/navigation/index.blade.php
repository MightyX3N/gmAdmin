{{-- gmAdmin's header: the billing site's parts, and the way back to the panel --}}
@php
    $panel = rtrim((string) \Paymenter\Extensions\Servers\GmAdmin\Config::get('panel_url', ''), '/');
    $links = [
        ['Store', url('/'), request()->is('/') || request()->is('gmadmin/buy*') || request()->is('products*')],
        ['What you have', route('services'), request()->is('services*')],
        ['Invoices', route('invoices'), request()->is('invoices*')],
        ['Credits', route('account.credits'), request()->is('account/credits')],
    ];
    $initials = Auth::check() ? strtoupper(mb_substr(Auth::user()->first_name ?: Auth::user()->email, 0, 2)) : '';
@endphp
<header x-data="{ open: false }" class="fixed top-0 inset-x-0 z-20 bg-background-secondary border-b border-neutral">
    <div class="flex items-center gap-3 px-4 py-2.5 min-h-[61px]">
        <a href="{{ url('/') }}" wire:navigate class="flex items-center gap-2.5 font-bold text-lg shrink-0">
            <span class="bg-primary text-white rounded-[7px] px-[7px] py-[3px] text-[15px]">gm</span>Billing
        </a>
        <nav aria-label="Billing" class="hidden md:flex gap-1 flex-1">
            @foreach ($links as [$label, $href, $on])
            <a href="{{ $href }}" wire:navigate @if($on) aria-current="page" @endif
                class="inline-flex items-center min-h-10 px-3 rounded-lg text-sm {{ $on ? 'bg-neutral text-base font-semibold' : 'text-base/80 hover:bg-neutral/50' }}">{{ $label }}</a>
            @endforeach
        </nav>
        <div class="flex-1 md:hidden"></div>
        @if ($panel)
        <a href="{{ $panel }}/" class="hidden sm:inline-flex items-center gap-2 min-h-10 px-3 rounded-lg border border-neutral text-sm font-semibold hover:bg-neutral/50">
            <x-ri-arrow-left-s-line class="size-4" />Back to the panel
        </a>
        @endif
        @auth
        <div x-data="{ me: false }" class="relative hidden md:block">
            <button type="button" @click="me = !me" @click.outside="me = false" aria-label="Your account"
                class="size-10 rounded-lg bg-pink-600 text-white font-bold inline-flex items-center justify-center">{{ $initials }}</button>
            <div x-show="me" x-cloak class="absolute right-0 top-12 w-52 p-1.5 rounded-xl border border-neutral bg-background-secondary flex flex-col text-sm">
                <a href="{{ route('account') }}" wire:navigate class="px-3 py-2.5 rounded-md hover:bg-neutral/50">Your account here</a>
                <a href="{{ route('account.payment-methods') }}" wire:navigate class="px-3 py-2.5 rounded-md hover:bg-neutral/50">Saved cards and PayPal</a>
                @if (Auth::user()->role_id)
                <a href="{{ url('/admin') }}" class="px-3 py-2.5 rounded-md hover:bg-neutral/50">Paymenter admin</a>
                @endif
                <div class="px-3 py-2.5 rounded-md hover:bg-neutral/50"><livewire:auth.logout /></div>
            </div>
        </div>
        @endauth
        <button type="button" class="md:hidden size-11 inline-flex items-center justify-center rounded-lg border border-neutral" @click="open = !open" aria-label="Menu" :aria-expanded="open">
            <x-ri-menu-line class="size-5" />
        </button>
    </div>
    <nav x-show="open" x-cloak aria-label="Billing" class="md:hidden flex flex-col gap-1 px-3 pb-3">
        @foreach ($links as [$label, $href, $on])
        <a href="{{ $href }}" wire:navigate class="min-h-11 flex items-center px-3 rounded-lg {{ $on ? 'bg-neutral font-semibold' : '' }}">{{ $label }}</a>
        @endforeach
        @auth
        <a href="{{ route('account.payment-methods') }}" wire:navigate class="min-h-11 flex items-center px-3 rounded-lg">Saved cards and PayPal</a>
        @endauth
        @if ($panel)
        <a href="{{ $panel }}/" class="min-h-11 flex items-center gap-2 px-3 rounded-lg border border-neutral font-semibold"><x-ri-arrow-left-s-line class="size-4" />Back to the panel</a>
        @endif
        @auth
        <div class="min-h-11 flex items-center px-3"><livewire:auth.logout /></div>
        @endauth
    </nav>
</header>

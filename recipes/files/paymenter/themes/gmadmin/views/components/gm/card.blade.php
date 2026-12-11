@props(['title' => null])
<section {{ $attributes->merge(['class' => 'bg-background-secondary border border-neutral rounded-xl p-4 flex flex-col gap-3 min-w-0']) }}>
    @if ($title)<h2 class="m-0 text-base font-semibold">{{ $title }}</h2>@endif
    {{ $slot }}
</section>

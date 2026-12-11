@props(['title', 'sub' => null])
<div {{ $attributes->merge(['class' => 'flex items-end gap-3 flex-wrap']) }}>
    <div class="flex-1 min-w-[220px]">
        <h1 class="m-0 text-[26px] font-bold">{{ $title }}</h1>
        @if ($sub)<p class="mt-1 mb-0 text-sm text-muted">{{ $sub }}</p>@endif
    </div>
    {{ $slot }}
</div>

@props(['primary' => false, 'href' => null])
@php $cls = 'inline-flex items-center justify-center gap-2 min-h-10 px-4 rounded-lg text-sm font-semibold border ' . ($primary ? 'bg-primary border-primary text-white hover:bg-primary/90' : 'border-neutral hover:bg-neutral/50'); @endphp
@if ($href)
<a href="{{ $href }}" {{ $attributes->merge(['class' => $cls]) }}>{{ $slot }}</a>
@else
<button {{ $attributes->merge(['type' => 'button', 'class' => $cls]) }}>{{ $slot }}</button>
@endif

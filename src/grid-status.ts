interface Status {
    symbol: string;
    description: string;
}

/** The preview starts on its first option. A task can have a disabled or unregistered marker. */
export function gridStatus(current: string | null, first: Status, registry: readonly Status[]): Status {
    if (current === null) return first;
    return registry.find(style => style.symbol === current) ?? { symbol: current, description: '' };
}

/** Keep the two input methods independent so leaving one restores the other. */
export function bindGridStatus(initial: Status, show: (style: Status) => void) {
    let focused: Status | undefined;
    let hovered: Status | undefined;
    show(initial);

    return (item: EventTarget, style: Status) => {
        item.addEventListener('mouseenter', () => {
            hovered = style;
            show(style);
        });
        item.addEventListener('mouseleave', () => {
            hovered = undefined;
            show(focused ?? initial);
        });
        item.addEventListener('focusin', () => {
            focused = style;
            show(style);
        });
        item.addEventListener('focusout', () => {
            focused = undefined;
            show(hovered ?? initial);
        });
        item.addEventListener('pointerdown', () => show(style));
    };
}

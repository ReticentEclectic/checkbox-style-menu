import { Plugin, MarkdownRenderer, MarkdownRenderChild, MarkdownPostProcessorContext, TFile, PluginSettingTab, App, Setting, ToggleComponent, SettingDefinition, SettingDefinitionItem, Editor, MarkdownView, MarkdownFileInfo, Platform, Notice, apiVersion, debounce } from 'obsidian';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { StateField, StateEffect } from '@codemirror/state';
import { createPopper, Instance as PopperInstance, Placement } from '@popperjs/core';
import { 
    isTasksPluginInstalled,
    shouldUseClickForToggle, 
    maybeShowTasksNotice,
    applyStyleViaClick,
    validateAndFixCompatibilitySettings,
    createCompatibilityWatcher,
    getTasksCompatibilityUIInfo
} from './plugin-compatibility';
import { resolveTaskLine, replaceTaskSymbol, taskMarker } from './reading-source';

/**
 * The short "What's new" summary shown on the About page: the contents of
 * whats-new/<manifest version>.md, baked in by esbuild at build time (see
 * esbuild.config.mjs) because a release only ships main.js, manifest.json and
 * styles.css. Empty when there's no summary file for this version.
 */
declare const __WHATS_NEW__: string;

const REPO_URL = 'https://github.com/ReticentEclectic/checkbox-style-menu';
const SUPPORT_URL = 'https://ko-fi.com/ReticentEclectic';

/**
 * INTERFACES AND TYPES
 * Define the data structures used throughout the plugin
 */

/** Configuration settings for checkbox style behavior and appearance */
interface CheckboxStyleSettings {
    styles: { [symbol: string]: boolean };                 // Which checkbox styles are enabled in the menu
    triggerMethod: 'long-press' | 'right-click' | 'both';  // How to trigger the menu
    longPressDuration: number;                             // Desktop long-press duration in milliseconds
    touchLongPressDuration: number;                        // Mobile long-press duration in milliseconds
    enableHapticFeedback: boolean;                         // Whether to provide haptic feedback on mobile
    enableTasksCompatibility: boolean;                     // Whether to integrate with Tasks plugin
    hasShownTasksNotice: boolean;                          // Track if we've shown the one-time notice
    cycleEnabled: boolean;                                 // Whether to override the default click-to-toggle cycle
    cycleStates: string[];                                 // Ordered sequence of symbols a plain click cycles through
}

/** Internal state for tracking user interactions (mouse/touch events) */
interface WidgetState {
    timer: number | null;            // Timer for long-press detection
    lastTarget: HTMLElement | null;  // Last checkbox element that was pressed
    pressPos: number | null;         // Document pos captured at mousedown/touchstart
    touchStart?: {                   // Touch gesture tracking data
        x: number; 
        y: number; 
        time: number;
    };
    cycleTarget: HTMLElement | null;    // Checkbox mousedown'd while the click-cycle is enabled
    cyclePos: number | null;            // Document pos captured at mousedown/touchstart for click-cycle
    cycleWasLongPress: boolean;         // Whether that mousedown escalated into a long-press
}

/**
 * Obsidian's public `Editor` type doesn't expose the underlying CodeMirror 6
 * `EditorView` instance backing it - there's no official, documented way to get
 * from an Editor down to the raw CM6 view. This narrow interface documents
 * exactly the one undocumented field we depend on (openMenuAtCursor), so the
 * rest of `Editor` stays fully type-checked instead of being opted out of
 * checking entirely via a blanket `any` cast.
 */
interface EditorWithCM extends Editor {
    cm?: EditorView;
}

/**
 * CONSTANTS AND CONFIGURATION
 * Central definition of all checkbox styles and behavioral parameters
 */

/** 
 * Master registry of all available checkbox styles
 * Each style has a symbol (the character inside [ ]) and a human-readable description
 */
const CHECKBOX_STYLES = [
    // Basic task states - commonly used in most task management systems
    { symbol: ' ', description: 'To-do' },
    { symbol: '/', description: 'Incomplete' },
    { symbol: 'x', description: 'Done' },
    { symbol: '-', description: 'Cancelled' },
    { symbol: '>', description: 'Forwarded' },
    { symbol: '<', description: 'Scheduling' },
    
    // Extended states for more detailed task tracking
    { symbol: '?', description: 'Question' },
    { symbol: '!', description: 'Important' },
    { symbol: '*', description: 'Star' },
    { symbol: '"', description: 'Quote' },
    { symbol: 'l', description: 'Location' },
    { symbol: 'b', description: 'Bookmark' },
    { symbol: 'i', description: 'Information' },
    { symbol: 'S', description: 'Savings' },
    { symbol: 'I', description: 'Idea' },
    { symbol: 'p', description: 'Pro' },
    { symbol: 'c', description: 'Con' },
    { symbol: 'f', description: 'Fire' },
    { symbol: 'k', description: 'Key' },
    { symbol: 'w', description: 'Win' },
    { symbol: 'u', description: 'Up' },
    { symbol: 'd', description: 'Down' },
] as const;

/** Default plugin configuration - basic styles enabled by default */
const DEFAULT_SETTINGS: CheckboxStyleSettings = {
    styles: Object.fromEntries(
        CHECKBOX_STYLES.map(style => [style.symbol, [' ', '/', 'x', '-'].includes(style.symbol)])
    ),
    triggerMethod: 'both',             // Default to both methods for maximum flexibility
    longPressDuration: 350,            // Desktop: shorter duration for precise mouse control
    touchLongPressDuration: 500,       // Mobile: longer duration to avoid accidental activation
    enableHapticFeedback: true,        // Haptic feedback on mobile enabled by default
    enableTasksCompatibility: false,   // Off by default - user must opt-in for Tasks integration
    hasShownTasksNotice: false,        // Haven't shown the notice yet
    cycleEnabled: false,               // Off by default - preserves Obsidian's native [ ] <-> [x] toggle
    cycleStates: [' ', 'x'],           // Mirrors the default cycle as a sensible starting point when enabled
};

/** 
 * Touch/gesture detection thresholds
 * These prevent accidental menu activation during scrolling or imprecise touches
 */
const SCROLL_THRESHOLD = 10;      // Pixels of movement before canceling long-press
const TAP_TIME_THRESHOLD = 300;   // Maximum duration for a tap vs. long-press
const MOBILE_MENU_GUTTER = 8;     // Px kept between the mobile menu and the screen edges (keep in sync with styles.css)
const GHOST_CLICK_GUARD_MS = 10; // How long a tapped mobile menu stays (invisible) to absorb the tap

/**
 * CODEMIRROR STATE EFFECTS
 * Define custom events for showing/hiding the style menu widget
 */

/** 
 * Effect to display the checkbox style menu
 * Contains all data needed to position and render the menu
 */
const showWidgetEffect = StateEffect.define<{ 
    pos: number;           // Document position where the checkbox was found
    target: HTMLElement;   // The actual checkbox DOM element
    view: EditorView;      // CodeMirror editor view for applying changes
    triggeredBy: 'long-press' | 'right-click' | 'hotkey'; // How the menu was triggered
}>({
    // Ensure the position stays valid when the document changes
    map: (val, change) => ({ 
        ...val,
        pos: change.mapPos(val.pos)
    })
});

/** Effect to hide the currently displayed style menu */
const hideWidgetEffect = StateEffect.define<void>();

/**
 * UTILITY FUNCTIONS
 * Reusable helper functions for common operations
 */

/** 
 * Triggers haptic feedback on mobile devices
 * Provides tactile confirmation when long-pressing checkboxes
 */
const triggerHapticFeedback = (duration = 50) => {
    if (Platform.isMobile && 'vibrate' in navigator) {
        navigator.vibrate(duration);
    }
};

/** 
 * Validates that an element is a legitimate checkbox target
 * Prevents the menu from appearing on checkboxes within the menu itself
 */
const isValidCheckboxTarget = (target: HTMLElement): boolean => {
    return target.matches('.task-list-item-checkbox') && !target.closest('.checkbox-style-menu-widget');
};

/**
 * Given the current checkbox symbol and a configured cycle, returns the next symbol.
 * If the current symbol isn't part of the cycle (e.g. hand-typed, or set by another
 * plugin), falls back to the first item in the cycle rather than getting stuck.
 */
const getNextCycleSymbol = (current: string, cycle: string[]): string => {
    const idx = cycle.indexOf(current);
    if (idx === -1) return cycle[0];
    return cycle[(idx + 1) % cycle.length];
};

interface CheckboxAccess {
    read(): string | null;
    write(symbol: string): void | Promise<void>;
    click(): void | Promise<void>;
    hide(): void;
    container: HTMLElement;
}

/**
 * Writes a single checkbox symbol directly into the document at the given position.
 * Standalone counterpart to CheckboxStyleWidget.applyCheckboxStyleDirect, used by the
 * click-to-cycle feature which has no widget/menu instance to operate through.
 * Returns false (no-op) if the position isn't actually on a checkbox line.
 */
const writeCheckboxSymbolAtPos = (view: EditorView, pos: number, symbol: string): boolean => {
    const line = view.state.doc.lineAt(pos);
    const marker = taskMarker(line.text);
    if (!marker) return false;

    const from = line.from + marker.offset;

    view.dispatch({
        changes: { from, to: from + 1, insert: symbol }
    });
    return true;
};

/** 
 * Throttle utility for performance optimization
 * Limits how frequently a function can be called (useful for scroll/resize events)
 */
const throttle = <T extends (...args: unknown[]) => void>(func: T, delay: number): T => {
    let lastCall = 0;
    return ((...args: Parameters<T>) => {
        const now = Date.now();
        if (now - lastCall >= delay) {
            lastCall = now;
            return func(...args);
        }
    }) as T;
};

/**
 * TARGET CHECKBOX OVERLAY MANAGEMENT
 * Creates an invisible overlay over the target checkbox to prevent normal click behavior
 * while the style menu is open. This prevents the target checkbox from getting toggled
 * accidentally from clicks or touches while the menu is active.
 */
class OverlayManager {
    private overlayElement: HTMLElement | null = null;
    private abortController: AbortController | null = null;
    private popperInstance: PopperInstance | null = null;

    /**
     * Creates an invisible overlay that covers the target checkbox exactly
     * Uses Popper.js to maintain perfect positioning even during scrolling
     */
    create(checkbox: HTMLElement): HTMLElement {
        this.remove(); // Clean up any existing overlay
        
        const editorContainer = checkbox.closest('.cm-editor')!;
        
        // Create overlay with same dimensions as checkbox
        this.overlayElement = createDiv({ cls: 'checkbox-overlay' });
        
        Object.assign(this.overlayElement.style, {
            position: 'absolute',
            width: `${checkbox.offsetWidth}px`,
            height: `${checkbox.offsetHeight}px`,
            zIndex: '499', // Just below the menu (500+) but above normal content
            pointerEvents: 'auto'
        });
        
        editorContainer.appendChild(this.overlayElement);
        
        // Use Popper.js to keep overlay perfectly aligned with checkbox
        this.setupPopper(checkbox);
        this.setupEventListeners();
        
        return this.overlayElement;
    }

    /**
     * Configures Popper.js to position the overlay exactly over the checkbox
     * Custom modifier ensures pixel-perfect alignment regardless of scrolling
     */
    private setupPopper(checkbox: HTMLElement) {
        if (!this.overlayElement) return;

        this.popperInstance = createPopper(checkbox, this.overlayElement, {
            placement: 'top-start', // Overridden by custom modifier
            strategy: 'absolute',
            modifiers: [
                {
                    // Custom modifier: position overlay exactly over reference element
                    name: 'exactOverlay',
                    enabled: true,
                    phase: 'main',
                    fn: ({ state }) => {
                        state.modifiersData.popperOffsets = {
                            x: state.rects.reference.x,
                            y: state.rects.reference.y,
                        };
                    },
                },
                // Disable standard Popper behaviors since we're doing exact positioning
                {
                    name: 'preventOverflow',
                    enabled: false,
                },
                {
                    name: 'flip',
                    enabled: false,
                },
                {
                    name: 'offset',
                    enabled: false,
                },
                {
                    name: 'computeStyles',
                    options: {
                        adaptive: false,
                        roundOffsets: false,
                    },
                },
                {
                    // Keep overlay positioned during scroll/resize events
                    name: 'eventListeners',
                    options: {
                        scroll: true,
                        resize: true,
                    },
                },
            ],
        });
    }

    /**
     * Sets up event handling for the overlay
     * Blocks normal checkbox interactions while allowing scroll behavior
     */
    private setupEventListeners() {
        if (!this.overlayElement) return;

        this.abortController = new AbortController();
        const { signal } = this.abortController;

        // Block all click/touch interactions on the overlay
        const preventEvent = (e: Event) => {
            e.preventDefault(); // Prevent checkbox toggle
            if (e.type !== 'mouseup') {
                e.stopPropagation();
                e.stopImmediatePropagation();
            }
            return false;
        };
        
        ['mouseup', 'mousedown', 'click', 'touchstart', 'touchend', 'touchcancel']
            .forEach(eventType => {
                this.overlayElement!.addEventListener(eventType, preventEvent, 
                    { signal, passive: false });
            });

        if (!Platform.isMobile) {
            // Desktop: Temporarily disable pointer events during scrolling
            // This allows the scroll to pass through to the editor beneath
            const throttledHandler = throttle(() => {
                if (this.overlayElement) {
                    this.overlayElement.addClass('is-scroll-passthrough');
                    window.setTimeout(() => {
                        if (this.overlayElement) {
                            this.overlayElement.removeClass('is-scroll-passthrough');
                        }
                    }, 10);
                }
            }, 16);

            this.overlayElement.addEventListener('wheel', throttledHandler, { signal });
        } else {
            // Mobile: Remove overlay immediately when scrolling starts
            // Mobile scrolling is more gesture-based and less precise
            let startY = 0;
            
            this.overlayElement.addEventListener('touchstart', (e: TouchEvent) => {
                startY = e.touches[0].clientY;
            }, { signal });
            
            this.overlayElement.addEventListener('touchmove', (e: TouchEvent) => {
                const currentY = e.touches[0].clientY;
                if (Math.abs(currentY - startY) > 10) {
                    this.remove();
                }
            }, { signal });
        }

        // Extra precision: force Popper updates during editor scrolling
        const editorContainer = this.overlayElement.closest('.cm-editor');
        if (editorContainer) {
            const updateOverlay = throttle(() => {
                void this.popperInstance?.update();
            }, 16);
            
            editorContainer.addEventListener('scroll', updateOverlay, { signal, passive: true });
        }
    }

    /** Cleans up all overlay resources */
    remove() {
        this.abortController?.abort();
        this.abortController = null;
        
        if (this.popperInstance) {
            this.popperInstance.destroy();
            this.popperInstance = null;
        }
        
        if (this.overlayElement) {
            this.overlayElement.remove();
            this.overlayElement = null;
        }
    }
}

/**
 * CHECKBOX STYLE MENU WIDGET
 * The main UI component that displays available checkbox styles
 * Handles rendering, positioning, user interaction, and style application
 */
class CheckboxStyleWidget {
    private menuElement: HTMLElement | null = null;
    private popperInstance: PopperInstance | null = null;
    private menuTimeout: number | null = null;
    private abortController: AbortController | null = null;
    private cleanupScrollIndicators?: () => void;
    private destroyed = false;
    private tapSelected = false;
    private closing = false;
    private renderChild: MarkdownRenderChild | null = null;

    constructor(
        private plugin: CheckboxStyleMenuPlugin, 
        private targetElement: HTMLElement,  // The checkbox DOM element
        private triggeredBy: 'long-press' | 'right-click' | 'hotkey',
        private access: CheckboxAccess
    ) {}

    /** Main entry point: creates and displays the style menu */
    async show() {
        await this.createMenu();
        if (this.destroyed || !this.menuElement || !this.targetElement.isConnected) return;
        this.setupPopper();           // Position the menu relative to checkbox
        this.setupScrollIndicators(); // Add scroll hints for mobile horizontal scrolling
        this.setupEventListeners();
        this.startDismissTimeout(Platform.isMobile ? 3000 : 2000); // Auto-hide timer
    }

    /** Hides the menu and cleans up all resources */
    hide() {
        if (this.destroyed || !this.menuElement) return;
        if (this.tapSelected && Platform.isMobile) {
            this.tapSelected = false;
            this.closing = true;
            this.menuElement.addClass('is-closing');
            window.setTimeout(() => this.hide(), GHOST_CLICK_GUARD_MS);
            return;
        }
        this.cleanup();
        // Remove any orphaned tooltips that might still be showing
        activeDocument.querySelectorAll('.tooltip, [class*="tooltip"]').forEach(el => el.remove());
        this.access.hide();
    }

    /**
     * Creates the menu DOM structure and populates it with enabled checkbox styles
     * Uses Obsidian's markdown renderer to ensure consistent checkbox appearance
     */
    private async createMenu() {
        if (this.destroyed) return;
        this.menuElement = createDiv({
            cls: 'checkbox-style-menu-widget',
            attr: { role: 'menu' } // Accessibility
        });

        // Get only the styles that are enabled in settings
        const enabledStyles = this.plugin.getEnabledStyles();
        if (enabledStyles.length === 0) {
            this.menuElement.textContent = 'No styles enabled';
        } else {
            await this.renderMenuContent(enabledStyles);
        }
        
        // Append to editor container to ensure proper positioning context
        if (!this.destroyed && this.menuElement && this.targetElement.isConnected) {
            this.access.container.appendChild(this.menuElement);
        }
    }

    /**
     * Configures Popper.js positioning for the menu
     * Different strategies for mobile vs desktop to optimize for different input methods
     */
    private setupPopper() {
        if (!this.menuElement) return;

        // Mobile: menu above checkbox (more thumb-friendly)
        // Desktop: menu to the left (doesn't obscure content)
        const placement: Placement = Platform.isMobile ? 'top-start' : 'left-start';
        
        // Mobile: line the menu's first checkbox up with the target checkbox. Measured once,
        // before Popper runs (the menu is already in the DOM by now), as the horizontal shift
        // from Popper's 'top-start' spot (menu's left edge = target's left edge) that puts
        // the two checkbox centers on the same vertical line. Passed to Popper as the offset
        // modifier's "skidding" so preventOverflow sees it and can correct for it - unlike the
        // old post-hoc `style.left` nudge, which ran after preventOverflow and undid it.
        const alignSkidding = Platform.isMobile ? this.measureFirstCheckboxSkidding() : 0;

        const baseModifiers = [
            { 
                name: 'offset', 
                options: { 
                    offset: Platform.isMobile ? [alignSkidding, 12] : [-8, 6] // Spacing from checkbox
                } 
            },
            { 
                name: 'flip', 
                options: { 
                    // Fallback positions if primary placement doesn't fit
                    fallbackPlacements: Platform.isMobile ? 
                        ['bottom-start'] : ['right-start'] 
                } 
            },
            { 
                name: 'preventOverflow', 
                enabled: Platform.isMobile,  // Only constrain mobile menus to viewport
                options: { 
                    boundary: 'viewport',
                    padding: MOBILE_MENU_GUTTER // Keep a small gutter from the screen edges
                } 
            },
        ];

        /**
         * All mobile horizontal positioning goes through Popper: 'top-start' + the alignment
         * skidding above, then preventOverflow keeps the menu MOBILE_MENU_GUTTER inside the
         * viewport. So a short menu stays aligned with the target until it reaches the right
         * edge and then stops moving, while a long menu (width capped in styles.css to the
         * viewport minus both gutters) fills the screen and scrolls.
         *
         * The earlier version did this alignment as a `style.left` nudge in a rAF after
         * Popper ran, plus a max-width computed from the target line's right edge. The nudge
         * pushed the menu back out of the region preventOverflow had just kept it in, and the
         * width cap mixed a viewport coordinate with a container-relative offset - that
         * combination was the off-screen bug for short menus at deep indents.
         */
        const config = {
            placement,
            modifiers: baseModifiers,
        };

        this.popperInstance = createPopper(this.targetElement, this.menuElement, config);
    }

    /**
     * Horizontal shift (px, negative = left) that moves the menu from Popper's 'top-start'
     * position so its first checkbox is centered over the target checkbox. Both centers are
     * measured relative to their own boxes, so it doesn't matter where the menu currently is.
     * Returns 0 if there's no checkbox to align to (e.g. "No styles enabled").
     */
    private measureFirstCheckboxSkidding(): number {
        if (!this.menuElement) return 0;

        const firstCheckbox = this.menuElement.querySelector('li .task-list-item-checkbox');
        if (!firstCheckbox) return 0;

        const menuRect = this.menuElement.getBoundingClientRect();
        const checkboxRect = firstCheckbox.getBoundingClientRect();
        const targetRect = this.targetElement.getBoundingClientRect();

        const checkboxCenterInMenu = (checkboxRect.left - menuRect.left) + checkboxRect.width / 2;
        return (targetRect.width / 2) - checkboxCenterInMenu;
    }

    /**
     * Sets up scroll indicators for mobile horizontal scrolling
     * Shows arrows (‹ ›) when there are more styles available off-screen
     */
    private setupScrollIndicators() {
        if (!Platform.isMobile || !this.menuElement) return;

        const ul = this.menuElement.querySelector('ul');
        if (!ul) return;

        // Updates the visibility of left/right scroll indicators
        const updateScrollIndicators = () => {
            window.requestAnimationFrame(() => {
                if (!ul || !this.menuElement) return; // Ensure elements still exist
                
                const { scrollLeft, scrollWidth, clientWidth } = ul;
                const canScrollLeft = scrollLeft > 5;  // Small threshold for rounding errors
                const canScrollRight = scrollLeft < scrollWidth - clientWidth - 5;

                // CSS classes control indicator visibility and styling
                this.menuElement.classList.toggle('has-scroll-left', canScrollLeft);
                this.menuElement.classList.toggle('has-scroll-right', canScrollRight);
            });
        };

        // Initial check after DOM settles
        window.setTimeout(updateScrollIndicators, 50);

        // Debounced scroll updates for performance
        const debouncedScrollUpdate = debounce(updateScrollIndicators, 16);
        ul.addEventListener('scroll', debouncedScrollUpdate, { passive: true });

        // Update indicators when menu size changes
        const resizeObserver = new ResizeObserver(updateScrollIndicators);
        resizeObserver.observe(ul);

        // Cleanup function to remove listeners when widget is destroyed
        this.cleanupScrollIndicators = () => {
            ul.removeEventListener('scroll', debouncedScrollUpdate);
            resizeObserver.disconnect();
        };
    }

    /**
     * Renders the menu content using Obsidian's markdown system
     * This ensures checkboxes look identical to those in normal documents
     */
    private async renderMenuContent(enabledStyles: Array<{ symbol: string; description: string; enabled: boolean }>) {
        if (!this.menuElement) return;

        // Create markdown list of checkboxes
        const markdown = enabledStyles.map(style => `- [${style.symbol}] `).join('\n');
        const renderChild = new MarkdownRenderChild(this.menuElement);
        this.renderChild = renderChild;
        this.plugin.addChild(renderChild);
        
        // Let Obsidian render the markdown (creates proper checkbox elements)
        await MarkdownRenderer.render(this.plugin.app, markdown, this.menuElement, '', renderChild);
        if (this.destroyed) return;

        // Create bottom status footer (left: status meaning, right: [symbol])
        const footer = this.menuElement.createDiv({ cls: 'checkbox-style-menu-footer' });
        const footerLabel = footer.createSpan({ cls: 'checkbox-style-menu-footer-label' });
        const footerSymbol = footer.createSpan({ cls: 'checkbox-style-menu-footer-symbol' });
        const setFooter = (style: { symbol: string; description: string }) => {
            footerLabel.textContent = style.description;
            footerSymbol.textContent = `[${style.symbol}]`;
        };
        const currentSymbol = this.access.read();
        const defaultStyle = enabledStyles.find(s => s.symbol === currentSymbol) ?? enabledStyles[0];
        if (defaultStyle) setFooter(defaultStyle);

        // Add metadata and hover/focus handlers to each rendered list item
        this.menuElement?.querySelectorAll('li').forEach((li, index) => {
            const style = enabledStyles[index];
            li.setAttribute('data-style-index', index.toString()); // For click handling
            li.setAttribute('role', 'menuitem'); // Accessibility
            li.setAttribute('tabindex', '0');     // Keyboard navigation
            li.setAttribute('aria-label', `${style.description} [${style.symbol}]`);

            li.addEventListener('mouseenter', () => setFooter(style));
            li.addEventListener('focus', () => setFooter(style));
        });

        this.menuElement.addEventListener('mouseleave', () => {
            if (defaultStyle) setFooter(defaultStyle);
        });
    }

    /**
     * Sets up all event handling for menu interaction and dismissal
     * Different strategies for mobile vs desktop input methods
     */
    private setupEventListeners() {
        if (!this.menuElement) return;

        this.abortController = new AbortController();
        const signal = this.abortController.signal;

        // Mobile-specific: hide menu on orientation change
        if (Platform.isMobile) {
            window.addEventListener('orientationchange', () => {
                this.hide();
            }, { signal });
            
            // Fallback for devices that don't fire orientationchange
            window.addEventListener('resize', () => {
                this.hide();
            }, { signal });
        }

        // Platform-specific interaction handling
        if (Platform.isMobile) {
            this.setupTouchHandling(signal);
        } else {
            // Desktop: Choose event based on trigger method
            const eventType = this.triggeredBy === 'long-press'
                ? "mouseup"
                : "click";
            
            this.menuElement.addEventListener(eventType, (e: MouseEvent) => {
                const li = (e.target as HTMLElement).closest('li');
                if (li) {
                    e.stopPropagation();
                    e.preventDefault();
                    this.handleStyleSelection(li);
                }
            }, { signal, capture: true });

            // Desktop: handle scrolling over the menu
            const throttledHandler = throttle(() => {
                if (this.menuElement) {
                    // Temporarily disable pointer events during scroll
                    this.menuElement.addClass('is-scroll-passthrough');
                    window.setTimeout(() => {
                        if (this.menuElement) {
                            this.menuElement.removeClass('is-scroll-passthrough');
                        }
                    }, 10);
                }
            }, 16);

            const editorContainer = this.access.container;
            if (editorContainer) {
                editorContainer.addEventListener('wheel', throttledHandler, { signal });
            }
        }

        this.setupTimeoutHandling(signal);
    }

    /**
     * Handles touch interactions for mobile devices
     * Implements proper tap detection vs scrolling gestures
     */
    private setupTouchHandling(signal: AbortSignal) {
        if (!this.menuElement) return;

        let touchStart: { x: number; y: number; time: number } | null = null;

        // Record initial touch position and time
        this.menuElement.addEventListener('touchstart', (e: TouchEvent) => {
            const touch = e.touches[0];
            touchStart = { x: touch.clientX, y: touch.clientY, time: Date.now() };
        }, { signal, passive: false });

        // Validate that touch end is actually a tap (not a scroll/drag)
        this.menuElement.addEventListener('touchend', (e: TouchEvent) => {
            const li = (e.target as HTMLElement).closest('li');
            if (!touchStart || !li) return;

            const touch = e.changedTouches[0];
            const deltaX = Math.abs(touch.clientX - touchStart.x);
            const deltaY = Math.abs(touch.clientY - touchStart.y);
            const duration = Date.now() - touchStart.time;

            // Only process as tap if movement is minimal and duration is short
            if (deltaX < SCROLL_THRESHOLD && deltaY < SCROLL_THRESHOLD && duration < TAP_TIME_THRESHOLD) {
                e.preventDefault();
                e.stopPropagation();
                if (!this.closing) {
                    this.tapSelected = true;
                    this.handleStyleSelection(li);
                }
            }
            touchStart = null;
        }, { signal, passive: false });

        // The menu lives inside the editor, so everything else a tap on it fires would
        // bubble up into the editor and Obsidian's own handlers - and in Live Preview, a tap
        // reaching those moves the cursor to the text under the menu. Stop it here.
        // Mouse-style events also get preventDefault so focus and the caret can't follow
        // the tap.
        for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'mousedown', 'mouseup', 'click', 'touchstart']) {
            this.menuElement.addEventListener(type, (e: Event) => {
                e.stopPropagation();
                if (type === 'mousedown' || type === 'mouseup' || type === 'click') e.preventDefault();
            }, { signal });
        }

        this.menuElement.addEventListener('touchcancel', () => {
            touchStart = null;
        }, { signal, passive: true });
    }

    /**
     * Handles menu auto-dismissal and outside-click behavior
     * Platform-specific timeout management for optimal UX
     */
    private setupTimeoutHandling(signal: AbortSignal) {
        if (!this.menuElement) return;

        const eventType = Platform.isMobile ? 'touchstart' : 'mousedown';

        // Hide menu when user interacts outside of it
        activeDocument.addEventListener(eventType, (e: Event) => {
            if (!this.menuElement?.contains(e.target as Node) && e.target !== this.targetElement) {
                this.hide();
            }
        }, { signal, capture: true });

        // Platform-specific timeout behavior
        if (Platform.isMobile) {
            // Mobile: pause auto-hide during interaction, resume after
            this.menuElement.addEventListener('touchstart', () => this.clearTimeout(), { signal });
            this.menuElement.addEventListener('touchend', (e) => {
                const li = (e.target as HTMLElement).closest('li');
                if (!li) { // Only restart timer if user didn't select a style
                    window.setTimeout(() => this.startDismissTimeout(3000), 100);
                }
            }, { signal });
        } else {
            // Desktop: pause auto-hide while hovering
            this.menuElement.addEventListener('mouseenter', () => this.clearTimeout(), { signal });
            this.menuElement.addEventListener('mouseleave', () => this.startDismissTimeout(2000), { signal });
        }
    }

    /**
     * Processes a user's style selection and applies it to the checkbox
     * Provides haptic feedback and updates the document
     */
    private handleStyleSelection(li: HTMLElement) {
        const index = parseInt(li.getAttribute('data-style-index') || '0', 10);
        const symbol = this.plugin.getEnabledStyles()[index].symbol;
        
        // Provide tactile feedback on mobile
        if (this.plugin.settings.enableHapticFeedback) {
            triggerHapticFeedback();
        }
        
        this.applyCheckboxStyle(symbol);
    }

    /** Auto-dismiss timeout management */
    private clearTimeout() {
        if (this.menuTimeout) {
            window.clearTimeout(this.menuTimeout);
            this.menuTimeout = null;
        }
    }

    private startDismissTimeout(delay: number) {
        this.clearTimeout();
        this.menuTimeout = window.setTimeout(() => this.hide(), delay);
    }

    /**
     * Gets the current checkbox symbol from the line
     * Used to determine whether a click or text change should be used
     */
    /**
     * Main checkbox style application method
     * 
     * Intelligently chooses between native click events and direct text changes
     * based on the current state, target state, and Tasks compatibility setting.
     * 
     * Strategy:
     * - When Tasks compatibility is enabled AND a click will work: use click
     *   (This allows Tasks to detect the change and add done dates)
     * - For all other cases: use direct text change
     *   (This gives precise control over the symbol)
     * 
     * The compatibility module handles the complex logic of determining when
     * clicks will produce the correct result based on Obsidian's native behavior.
     */
    private applyCheckboxStyle(symbol: string) {
        const currentSymbol = this.access.read();
        
        if (!currentSymbol) {
            console.error('Checkbox Style Menu: Could not determine current symbol');
            return;
        }

        // No-op case: user selected the current state
        // Just dismiss the menu without making any changes
        if (currentSymbol === symbol) {
            this.hide();
            return;
        }

        // Show the one-time Tasks integration notice if appropriate
        // This is delegated to the compatibility module
        maybeShowTasksNotice(
            this.plugin.app,
            symbol,
            {
                enableTasksCompatibility: this.plugin.settings.enableTasksCompatibility,
                hasShownTasksNotice: this.plugin.settings.hasShownTasksNotice
            },
            async () => {
                this.plugin.settings.hasShownTasksNotice = true;
                await this.plugin.saveSettings();
            }
        );

        // IMPORTANT: Determine if Tasks plugin is actually installed and active before proceeding
        // Do not rely on enableTasksCompatibility alone
        // Editor extensions can outlive plugin enable/disable events
        const tasksActuallyAvailable =
            this.plugin.settings.enableTasksCompatibility &&
            isTasksPluginInstalled(this.plugin.app);

        // Use the compatibility module to determine the best approach
        // This encapsulates all the complex logic about when clicks work
        const useClick = shouldUseClickForToggle(
            currentSymbol,
            symbol,
            tasksActuallyAvailable
        );

        if (useClick) {
            // Delegate to compatibility module for click-based application
            void this.access.click();
            
            // Hide menu after short delay to allow click to process
            window.setTimeout(() => {
                this.hide();
            }, 20);

            // Fallback: if Obsidian / Tasks ignored the synthetic click, apply directly
            const access = this.access;
            window.setTimeout(() => {
                if (access.read() === currentSymbol) {
                    void access.write(symbol);
                }
            }, 50);
        } else {
            // Use direct text change for precise control
            void this.access.write(symbol);
            this.hide();
        }
    }

    /**
     * Cleanup all resources when widget is destroyed
     * Ensures no memory leaks or orphaned event listeners
     */
    private cleanup() {
        this.clearTimeout();
        this.abortController?.abort();
        this.abortController = null;
        
        this.cleanupScrollIndicators?.();
        this.cleanupScrollIndicators = undefined;
        
        if (this.popperInstance) {
            this.popperInstance.destroy();
            this.popperInstance = null;
        }

        if (this.renderChild) {
            this.plugin.removeChild(this.renderChild);
            this.renderChild = null;
        }
        
        if (this.menuElement) {
            this.menuElement.remove();
            this.menuElement = null;
        }
    }

    destroy() {
        this.destroyed = true;
        this.cleanup();
    }
}

/**
 * CODEMIRROR STATE MANAGEMENT
 * Integrates the checkbox widget with CodeMirror's state system
 * This ensures the widget properly responds to document changes and editor lifecycle events
 */

/** 
 * Manages the global state of checkbox widgets and overlays
 * Only one widget can be active at a time per editor
 */
const checkboxWidgetState = StateField.define<{
    widget: CheckboxStyleWidget | null;
    overlayManager: OverlayManager;
}>({
    create: () => ({ widget: null, overlayManager: new OverlayManager() }),
    update(state, tr) {
        let widget = state.widget;
        const overlayManager = state.overlayManager;

        // Process any widget-related effects in this transaction
        for (const effect of tr.effects) {
            if (effect.is(showWidgetEffect)) {
                // Show new widget (destroy any existing one first)
                const { pos, target, view, triggeredBy } = effect.value;
                const plugin = tr.state.field(pluginInstanceField);
                if (!plugin) return state;
                
                widget?.destroy();
                const access: CheckboxAccess = {
                    container: view.dom,
                    read: () => {
                        const line = view.state.doc.lineAt(pos);
                        return taskMarker(line.text)?.symbol ?? null;
                    },
                    write: symbol => { writeCheckboxSymbolAtPos(view, pos, symbol); },
                    click: () => { applyStyleViaClick(target, overlayManager); },
                    hide: () => view.dispatch({ effects: hideWidgetEffect.of(undefined) })
                };
                widget = new CheckboxStyleWidget(plugin, target, triggeredBy, access);
                void widget.show();
                
            } else if (effect.is(hideWidgetEffect)) {
                // Hide current widget and clean up overlay
                widget?.destroy();
                widget = null;
                overlayManager.remove();
            }
        }

        return { widget, overlayManager };
    }
});

/** Provides widgets access to the main plugin instance */
const pluginInstanceField = StateField.define<CheckboxStyleMenuPlugin | null>({
    create: () => null,
    update: (value) => value
});

/**
 * INTERACTION HANDLER
 * Detects long-press and right-click gestures on checkboxes and triggers the style menu
 * Handles both mouse (desktop) and touch (mobile) input methods
 */
class InteractionHandler {
    private state: WidgetState = {
        timer: null,
        lastTarget: null,
        pressPos: null,
        cycleTarget: null,
        cyclePos: null,
        cycleWasLongPress: false
    };
    private abortController: AbortController | null = null;

    constructor(private view: EditorView, private plugin: CheckboxStyleMenuPlugin) {
        this.setupEventListeners();
    }

    /**
     * Registers platform-appropriate event listeners
     * Desktop: mousedown/mouseup for long-press + contextmenu for right-click
     * Mobile: touchstart/touchend/touchmove for finger-friendly gestures
     * 
     * On desktop, checks settings dynamically so changes take effect immediately
     */
    private setupEventListeners() {
        this.abortController = new AbortController();
        const { signal } = this.abortController;
        const doc = this.view.dom.ownerDocument;

        if (Platform.isMobile) {
            this.view.dom.addEventListener('touchstart', (event) => this.handleTouchStart(event), { signal, capture: true, passive: false });
            this.view.dom.addEventListener('touchend', () => this.handleTouchEnd(), { signal, passive: false });
            this.view.dom.addEventListener('touchcancel', () => {
                this.clearTimer();
                this.state.lastTarget = null;
                this.state.pressPos = null;
                this.state.cycleTarget = null;
                this.state.cyclePos = null;
            }, { signal });
            this.view.dom.addEventListener('touchmove', (event) => this.handleTouchMove(event), { signal, passive: false });
        } else {
            this.view.dom.addEventListener('mousedown', (event) => this.handleMouseDown(event), { signal, capture: true });
            doc.addEventListener('mouseup', () => this.handleMouseUp(), { signal, capture: true });
            this.view.dom.addEventListener('contextmenu', (event) => this.handleContextMenu(event), { signal, capture: true });
        }

        // Click-to-cycle: Obsidian wires its native checkbox toggle to 'mousedown'/'touchstart'
        // (not 'click') for Live Preview widgets, so preventDefault has to happen there - by
        // 'click' time the native toggle has already run and already touched the DOM. We still
        // also suppress the trailing 'click' so the browser doesn't flash the native state
        // first. Registered in the capture phase so we run before Obsidian's own handler.
        if (Platform.isMobile) {
            this.view.dom.addEventListener('touchstart', (event) => this.handleCyclePress(event), { signal, capture: true, passive: false });
        } else {
            this.view.dom.addEventListener('mousedown', (event) => this.handleCyclePress(event), { signal, capture: true });
        }
        this.view.dom.addEventListener('click', (event) => this.handleCycleClickSuppress(event), { signal, capture: true });
    }

    /**
     * Preempts Obsidian's native checkbox toggle the moment it actually fires. The
     * symbol change itself is applied on release (handleMouseUp/handleTouchEnd) once
     * it's known whether this turned into a long-press rather than a plain tap/click.
     */
    private handleCyclePress(event: MouseEvent | TouchEvent) {
        if (!event.isTrusted) return;
        if (!this.plugin.settings.cycleEnabled) return;
        if ('button' in event && event.button !== 0) return; // Left click only; leave right-click to handleContextMenu

        const target = event.target as HTMLElement;
        if (!isValidCheckboxTarget(target)) return;
        if (this.plugin.settings.cycleStates.length < 2) return; // Not a usable cycle

        const pos = this.posForCheckbox(target);
        if (pos === null) return;

        // Prevent Obsidian/CodeMirror from moving selection onto this line and detaching
        // the checkbox widget before mouseup/touchend fires.
        event.preventDefault();
        event.stopPropagation();
        this.state.cycleTarget = target;
        this.state.cyclePos = pos;
        this.state.cycleWasLongPress = false;
    }

    /** Suppresses the trailing click's default action, mirroring the preemption above */
    private handleCycleClickSuppress(event: MouseEvent) {
        // Never suppress synthetic clicks (e.g. Tasks plugin compatibility via applyStyleViaClick)
        if (!event.isTrusted) return;
        if (!this.plugin.settings.cycleEnabled) return;

        const target = event.target as HTMLElement;
        if (!isValidCheckboxTarget(target)) return;
        if (this.plugin.settings.cycleStates.length < 2) return;

        event.preventDefault();
        event.stopPropagation();
    }

    private posForCheckbox(target: HTMLElement): number | null {
        if (!target.isConnected || !this.view.dom.contains(target)) return null;
        const pos = this.view.posAtDOM(target.closest('.cm-line') ?? target);
        if (pos === null || pos < 0 || pos > this.view.state.doc.length) return null;
        return pos;
    }

    /** Writes the next symbol in the configured cycle for the given checkbox */
    private applyCycleStep(target: HTMLElement, fallbackPos: number | null = null) {
        const cycle = this.plugin.settings.cycleStates;

        const pos = this.posForCheckbox(target) ?? fallbackPos;
        if (pos === null || pos < 0 || pos > this.view.state.doc.length) return;

        const line = this.view.state.doc.lineAt(pos);
        const marker = taskMarker(line.text);
        if (!marker) return;

        const nextSymbol = getNextCycleSymbol(marker.symbol, cycle);
        writeCheckboxSymbolAtPos(this.view, pos, nextSymbol);
    }

    /** Clean up event listeners when handler is destroyed */
    destroy() {
        this.clearTimer();
        this.abortController?.abort();
        this.abortController = null;
    }

    /** Cancels any active long-press timer */
    private clearTimer() {
        if (this.state.timer) {
            window.clearTimeout(this.state.timer);
            this.state.timer = null;
        }
    }

    /**
     * Handles successful long-press detection
     * Delegates to the centralized menu trigger method
     */
    private handleLongPress(target: HTMLElement, fallbackPos: number | null = null) {
        const pos = this.posForCheckbox(target) ?? fallbackPos;
        if (pos === null || pos < 0 || pos > this.view.state.doc.length) return;

        // If the click-cycle also armed for this same press, mark it as a long-press
        // so the release handler doesn't also apply a cycle step on top of the menu.
        if (this.state.cycleTarget === target) {
            this.state.cycleWasLongPress = true;
        }

        // Trigger with long-press method
        this.plugin.showCheckboxMenu(this.view, target, pos, 'long-press');
    }

    /**
     * DESKTOP MOUSE INTERACTION HANDLERS
     * Handles both long-press and right-click interactions
     */

    /**
     * Handles right-click (context menu) events
     * Only triggers on valid checkboxes, preserving default behavior elsewhere
     * Checks settings dynamically to respect user preference
     */
    private handleContextMenu(event: MouseEvent) {
        const target = event.target as HTMLElement;
        
        // Check if right-click is enabled in settings
        const triggerMethod = this.plugin.settings.triggerMethod;
        if (triggerMethod !== 'right-click' && triggerMethod !== 'both') {
            return; // Right-click not enabled, let default behavior happen
        }
        
        // Only intercept right-clicks specifically on checkboxes
        if (isValidCheckboxTarget(target)) {
            event.preventDefault(); // Prevent default context menu
            event.stopPropagation(); // Prevent event bubbling
            
            // Cancel any pending long-press timer (if both methods enabled)
            this.clearTimer();
            this.state.lastTarget = null;
            this.state.pressPos = null;
            
            const pos = this.posForCheckbox(target);
            if (pos === null) return;
            
            // Trigger with right-click method
            this.plugin.showCheckboxMenu(this.view, target, pos, 'right-click');
        }
        // If not a checkbox, let the event propagate normally for default context menu
    }

    private handleMouseDown(event: MouseEvent) {
        if (!event.isTrusted || event.button !== 0) return;
        const target = event.target as HTMLElement;
        
        // Check if long-press is enabled in settings
        const triggerMethod = this.plugin.settings.triggerMethod;
        if (triggerMethod !== 'long-press' && triggerMethod !== 'both') {
            return; // Long-press not enabled, ignore
        }
        
        if (isValidCheckboxTarget(target)) {
            this.state.lastTarget = target;
            this.state.pressPos = this.posForCheckbox(target);
            this.clearTimer();
            
            // Start long-press timer
            const capturedPos = this.state.pressPos;
            this.state.timer = window.setTimeout(() => {
                if (this.state.lastTarget === target) { // Ensure mouse is still on same element
                    this.handleLongPress(target, capturedPos);
                    event.preventDefault(); // Prevent normal click behavior
                }
            }, this.plugin.settings.longPressDuration);
        }
    }

    private handleMouseUp() {
        // Mouse released - cancel any pending long-press
        this.clearTimer();
        this.state.lastTarget = null;
        this.state.pressPos = null;

        // Apply the cycle step now, unless this press escalated into a long-press
        // (in which case the style menu is already showing instead)
        if (this.state.cycleTarget) {
            const target = this.state.cycleTarget;
            const cyclePos = this.state.cyclePos;
            const wasLongPress = this.state.cycleWasLongPress;
            this.state.cycleTarget = null;
            this.state.cyclePos = null;
            this.state.cycleWasLongPress = false;

            if (!wasLongPress) {
                this.applyCycleStep(target, cyclePos);
            }
        }
    }

    /**
     * MOBILE TOUCH INTERACTION HANDLERS
     * More complex: must distinguish between taps, scrolls, and long-presses
     */

    private handleTouchStart(event: TouchEvent) {
        const target = event.target as HTMLElement;
        
        // Only handle single-finger touches on valid checkboxes
        if (isValidCheckboxTarget(target) && event.touches.length === 1) {
            const touch = event.touches[0];
            this.state.lastTarget = target;
            
            // Record initial touch data for gesture recognition
            this.state.touchStart = { 
                x: touch.clientX, 
                y: touch.clientY, 
                time: Date.now() 
            };
            this.clearTimer();
            
            // Start long-press timer (longer duration for mobile)
            this.state.timer = window.setTimeout(() => {
                if (this.state.lastTarget === target) {
                    this.handleLongPress(target);
                    event.preventDefault();
                }
            }, this.plugin.settings.touchLongPressDuration);
        }
    }

    /**
     * Cancels long-press if user starts scrolling
     * Prevents accidental menu activation during normal scrolling
     */
    private handleTouchMove(event: TouchEvent) {
        if (this.state.touchStart && event.touches.length === 1) {
            const touch = event.touches[0];
            const deltaX = Math.abs(touch.clientX - this.state.touchStart.x);
            const deltaY = Math.abs(touch.clientY - this.state.touchStart.y);
            
            // If finger moved too far, this is a scroll gesture, not a long-press
            if (deltaX > SCROLL_THRESHOLD || deltaY > SCROLL_THRESHOLD) {
                this.clearTimer();
                this.state.lastTarget = null;
                this.state.touchStart = undefined;
                // A scroll, not a tap - don't apply a cycle step on touchend either
                this.state.cycleTarget = null;
                this.state.cycleWasLongPress = false;
            }
        }
    }

    private handleTouchEnd() {
        // Touch ended - cancel any pending long-press
        this.clearTimer();
        this.state.lastTarget = null;
        this.state.touchStart = undefined;

        // Apply the cycle step now, unless this press escalated into a long-press
        if (this.state.cycleTarget) {
            const target = this.state.cycleTarget;
            const wasLongPress = this.state.cycleWasLongPress;
            this.state.cycleTarget = null;
            this.state.cycleWasLongPress = false;

            if (!wasLongPress) {
                this.applyCycleStep(target);
            }
        }
    }
}

interface ResolvedReadingTask {
    file: TFile;
    line: number;
    original: string;
    checkbox: HTMLElement;
}

class ReadingCheckboxHandler extends MarkdownRenderChild {
    private abort = new AbortController();
    private timer: number | null = null;
    private start: { x: number; y: number } | null = null;
    private suppressClick = false;
    private nativeClick = false;
    private selectionGuard: AbortController | null = null;
    private guardElements: HTMLElement[] = [];
    private widget: CheckboxStyleWidget | null = null;

    constructor(
        container: HTMLElement,
        private plugin: CheckboxStyleMenuPlugin,
        private ctx: MarkdownPostProcessorContext
    ) {
        super(container);
    }

    onload() {
        const root = this.containerEl;
        const signal = this.abort.signal;
        const menuEnabled = () => this.plugin.settings.triggerMethod !== 'right-click';
        const show = (checkbox: HTMLElement, trigger: 'long-press' | 'right-click') => {
            const resolved = this.resolveTarget(checkbox);
            if (!resolved) return;
            if (trigger === 'long-press') this.suppressClick = true;
            if (this.plugin.settings.enableHapticFeedback) triggerHapticFeedback(75);
            this.widget?.destroy();
            let currentOriginal = resolved.original;
            const access: CheckboxAccess = {
                container: checkbox.closest('.markdown-preview-view') as HTMLElement ?? root,
                read: () => taskMarker(currentOriginal)?.symbol ?? null,
                write: async symbol => {
                    const updated = await this.change({ ...resolved, original: currentOriginal }, symbol);
                    if (updated !== null) currentOriginal = updated;
                },
                click: () => this.clickNativeCheckbox({ ...resolved, original: currentOriginal }),
                hide: () => { this.widget?.destroy(); this.widget = null; }
            };
            this.widget = new CheckboxStyleWidget(this.plugin, checkbox, trigger, access);
            void this.widget.show();
        };
        const begin = (event: Event, x: number, y: number, isTouch = false) => {
            const checkbox = this.checkboxFromEvent(event);
            if (!checkbox || !menuEnabled()) return;
            this.release();
            this.suppressClick = false;
            this.start = { x, y };
            if (isTouch && Platform.isIosApp) this.guardSelection(checkbox);
            this.timer = window.setTimeout(() => show(checkbox, 'long-press'),
                isTouch ? this.plugin.settings.touchLongPressDuration : this.plugin.settings.longPressDuration);
        };
        root.addEventListener('mousedown', e => {
            if (e.isTrusted && e.button === 0) begin(e, e.clientX, e.clientY);
        }, { signal, capture: true });
        root.addEventListener('touchstart', e => {
            if (e.touches.length === 1) begin(e, e.touches[0].clientX, e.touches[0].clientY, true);
            else this.release();
        }, { signal, capture: true, passive: true });
        root.addEventListener('touchmove', e => {
            if (this.start && e.touches.length === 1 &&
                (Math.abs(e.touches[0].clientX - this.start.x) > SCROLL_THRESHOLD ||
                 Math.abs(e.touches[0].clientY - this.start.y) > SCROLL_THRESHOLD)) this.release();
        }, { signal, capture: true, passive: true });
        root.addEventListener('mouseup', () => this.release(), { signal, capture: true });
        root.addEventListener('touchend', e => {
            if (this.start && this.suppressClick) {
                e.preventDefault();
                this.suppressClick = false;
            }
            this.release();
        }, { signal, capture: true, passive: false });
        root.addEventListener('touchcancel', () => this.release(), { signal, capture: true });
        root.addEventListener('contextmenu', e => {
            const checkbox = this.checkboxFromEvent(e);
            if (!checkbox || this.plugin.settings.triggerMethod === 'long-press') return;
            e.preventDefault(); e.stopImmediatePropagation(); this.release(); show(checkbox, 'right-click');
        }, { signal, capture: true });
        root.addEventListener('click', e => {
            const checkbox = this.checkboxFromEvent(e);
            if (!checkbox || !e.isTrusted || this.nativeClick) return;
            if (this.suppressClick) {
                e.preventDefault();
                e.stopImmediatePropagation();
                this.suppressClick = false;
                return;
            }
            if (!this.plugin.settings.cycleEnabled || this.plugin.settings.cycleStates.length < 2) return;
            const resolved = this.resolveTarget(checkbox);
            const current = resolved ? taskMarker(resolved.original)?.symbol : null;
            if (!resolved || !current) return;
            e.preventDefault(); e.stopImmediatePropagation();
            void this.change(resolved, getNextCycleSymbol(current, this.plugin.settings.cycleStates));
        }, { signal, capture: true });
    }

    private checkboxFromEvent(event: Event): HTMLElement | null {
        const target = event.target;
        const win = this.containerEl.ownerDocument.defaultView;
        if (!win || !(target instanceof win.HTMLElement)) return null;
        if (!target.matches('.task-list-item-checkbox') || target.closest('.checkbox-style-menu-widget, .block-language-tasks')) {
            return null;
        }
        return target.closest('.markdown-preview-view') ? target : null;
    }

    private resolveTarget(checkbox: HTMLElement): ResolvedReadingTask | null {
        const file = this.plugin.app.vault.getAbstractFileByPath(this.ctx.sourcePath);
        if (!(file instanceof TFile) || file.extension !== 'md') return null;
        const li = checkbox.closest('li');
        const section = (li ? this.ctx.getSectionInfo(li) : null)
            ?? this.ctx.getSectionInfo(checkbox)
            ?? this.ctx.getSectionInfo(this.containerEl);
        if (!section) return null;
        const itemLine = li?.getAttribute('data-line') ?? null;
        const offset = itemLine !== null && /^\d+$/.test(itemLine)
            ? itemLine
            : checkbox.getAttribute('data-line');
        const snapshot = section.text.split('\n');
        const line = resolveTaskLine(snapshot, section, offset, snapshot);
        if (line === null) return null;
        const original = snapshot[line];
        if (original === undefined) return null;
        return { file, line, original, checkbox };
    }

    // Adapted from Alexander Kramarev's selection guard in PR #5.
    private guardSelection(checkbox: HTMLElement) {
        const line = checkbox.closest<HTMLElement>('li.task-list-item') ?? this.containerEl;
        line.addClass('checkbox-style-menu-native-gesture-guard');
        checkbox.addClass('checkbox-style-menu-native-gesture-guard');
        this.guardElements = [line, checkbox];
        this.selectionGuard = new AbortController();
        const { signal } = this.selectionGuard;
        const belongsToTask = (node: Node | null) => {
            const element = node?.instanceOf(Element) ? node : node?.parentElement;
            return element?.closest('li.task-list-item') === line;
        };
        const preventNativeGesture = (event: Event) => {
            const target = event.target as Node | null;
            if (!target?.instanceOf?.(Node) || !belongsToTask(target)) return;
            event.preventDefault();
            event.stopImmediatePropagation();
        };
        const doc = line.ownerDocument;
        doc.addEventListener('scroll', () => this.release(), { signal, capture: true });
        doc.addEventListener('selectstart', preventNativeGesture, { signal, capture: true });
        doc.addEventListener('contextmenu', preventNativeGesture, { signal, capture: true });
        doc.addEventListener('selectionchange', () => {
            const selection = doc.getSelection();
            if (selection && !selection.isCollapsed && belongsToTask(selection.anchorNode)) {
                selection.removeAllRanges();
            }
        }, { signal });
    }

    private staleTaskNotice() {
        new Notice('This task changed. Reopen the note and try again.', 2500);
    }

    private findOpenSourceView(file: TFile): MarkdownView | undefined {
        return this.plugin.app.workspace.getLeavesOfType('markdown')
            .map(leaf => leaf.view)
            .find((view): view is MarkdownView =>
                view instanceof MarkdownView && view.file === file && view.getMode() === 'source'
            );
    }

    private async clickNativeCheckbox(target: ResolvedReadingTask) {
        const previous = target.original;
        const sourceView = this.findOpenSourceView(target.file);
        if (sourceView) {
            if (sourceView.editor.getLine(target.line) !== previous.replace(/\r$/, '')) {
                this.staleTaskNotice();
                return;
            }
        } else {
            const data = await this.plugin.app.vault.read(target.file).catch(() => null);
            if (this.abort.signal.aborted || !target.checkbox.isConnected) return;
            if (data?.split('\n')[target.line] !== previous) {
                this.staleTaskNotice();
                return;
            }
        }

        this.nativeClick = true;
        try {
            target.checkbox.click();
        } finally {
            this.nativeClick = false;
        }
    }

    private async change(target: ResolvedReadingTask, symbol: string): Promise<string | null> {
        const previous = target.original;
        const updated = replaceTaskSymbol(previous, 0, previous, symbol);
        if (updated === previous) return null;

        // Prefer an open source/Live Preview editor so unsaved edits are never overwritten.
        const sourceView = this.findOpenSourceView(target.file);
        if (sourceView) {
            const currentLine = sourceView.editor.getLine(target.line);
            if (currentLine !== previous.replace(/\r$/, '')) {
                this.staleTaskNotice();
                return null;
            }
            const marker = taskMarker(currentLine);
            if (!marker) return null;
            sourceView.editor.replaceRange(
                symbol,
                { line: target.line, ch: marker.offset },
                { line: target.line, ch: marker.offset + 1 }
            );
            return updated;
        }

        let stale = false;
        const result = await this.plugin.app.vault.process(target.file, data => {
            stale = data.split('\n')[target.line] !== previous;
            return stale ? data : replaceTaskSymbol(data, target.line, previous, symbol);
        }).catch(() => null);
        if (stale) {
            this.staleTaskNotice();
            return null;
        }
        if (result === null) {
            new Notice('Could not update this task.', 2500);
            return null;
        }
        return updated;
    }

    private release() {
        if (this.timer !== null) window.clearTimeout(this.timer);
        this.timer = null;
        this.start = null;
        if (!this.selectionGuard) return;
        this.selectionGuard.abort();
        this.selectionGuard = null;
        for (const el of this.guardElements) {
            el.removeClass('checkbox-style-menu-native-gesture-guard');
        }
        this.guardElements = [];
    }

    onunload() {
        this.release();
        this.abort.abort();
        this.widget?.destroy();
        this.plugin.releaseReadingCheckbox(this.containerEl, this);
    }
}

/**
 * CODEMIRROR VIEW PLUGIN
 * Integrates the interaction handler into CodeMirror's plugin system
 * Ensures proper lifecycle management and access to plugin instance
 */
const checkboxViewPlugin = ViewPlugin.fromClass(class {
    private interactionHandler: InteractionHandler | null = null;

    constructor(private view: EditorView) {
        // Get plugin instance from editor state
        const plugin = this.view.state.field(pluginInstanceField);
        if (plugin) {
            this.interactionHandler = new InteractionHandler(view, plugin);
        }
    }

    destroy() {
        this.interactionHandler?.destroy();
    }
});

/**
 * MAIN PLUGIN CLASS
 * Coordinates all components and manages plugin lifecycle
 * Handles settings, registration with Obsidian, and provides public API
 */
export default class CheckboxStyleMenuPlugin extends Plugin {
    settings!: CheckboxStyleSettings;
    public checkboxStyles = CHECKBOX_STYLES.map(style => ({ ...style, enabled: false }));
    private readingHandlers = new WeakMap<HTMLElement, ReadingCheckboxHandler>();

    releaseReadingCheckbox(checkbox: HTMLElement, handler: ReadingCheckboxHandler) {
        if (this.readingHandlers.get(checkbox) === handler) this.readingHandlers.delete(checkbox);
    }
    
    /** 
     * Performance optimization: cache enabled styles to avoid filtering repeatedly
     * Invalidated whenever settings change
     */
    private cachedEnabledStyles: Array<{ symbol: string; description: string; enabled: boolean }> | null = null;

    async onload() {
        await this.loadSettings();
        this.validateCompatibilitySettings(); // Check compatibility settings on load
        this.registerCompatibilityWatcher(); // Watch for plugin enable/disables
        this.updateCheckboxStyles();      // Apply loaded settings to style definitions
        this.registerEditorExtensions();  // Hook into CodeMirror
        this.registerMarkdownPostProcessor((el, ctx) => this.processReadingCheckboxes(el, ctx), 100);
        this.addSettingTab(new CheckboxStyleSettingTab(this.app, this)); // Add settings UI
        this.registerCommands();          // Register hotkey commands
    }

    private processReadingCheckboxes(el: HTMLElement, ctx: MarkdownPostProcessorContext) {
        if (!el.querySelector('.task-list-item-checkbox') || el.closest('.checkbox-style-menu-widget, .block-language-tasks')) return;
        this.readingHandlers.get(el)?.unload();
        const handler = new ReadingCheckboxHandler(el, this, ctx);
        this.readingHandlers.set(el, handler);
        ctx.addChild(handler);
    }

    /**
     * Validates compatibility settings on plugin load
     * 
     * Automatically disables Tasks integration if Tasks plugin is not available.
     * This prevents invalid states where compatibility is enabled but Tasks is missing,
     * which would cause incorrect checkbox behavior.
     * 
     * This check runs:
     * - When the plugin loads (on Obsidian startup)
     * - When settings are opened (in the settings UI)
     * 
     * This ensures compatibility is always disabled if Tasks is unavailable,
     * even if the user never opens the settings panel.
     */
    private validateCompatibilitySettings(): void {
        const { wasChanged } = validateAndFixCompatibilitySettings(
            this.settings,
            this.app
        );

        // Save if changes were made
        if (wasChanged) {
            void this.saveSettings();
            // Don't show a notice on startup - only in settings UI
            // This avoids annoying users every time they start Obsidian
        }
    }

    /**
     * Watch for Obsidian layout changes to detect plugin enable/disables
     * Ensures 3rd-party compatibility settings remain valid
     */
    private registerCompatibilityWatcher() {
        const watcherCallback = createCompatibilityWatcher(
            this.app,
            this.settings,
            async () => {
                await this.saveSettings();
            }
        );

        this.registerEvent(
            this.app.workspace.on('layout-change', watcherCallback)
        );
    }

    /**
     * Register hotkey command to open menu at cursor
     * Allows users to trigger the menu via keyboard shortcut
     */
    private registerCommands() {
        this.addCommand({
            id: 'open-menu-at-cursor',
            name: 'Open menu at cursor',
            editorCallback: (editor, view) => {
                this.openMenuAtCursor(editor, view);
            }
        });

        this.addCommand({
            id: 'cycle-checkbox-status',
            name: 'Cycle checkbox status',
            editorCallback: (editor) => {
                this.cycleCheckboxAtCursor(editor);
            }
        });
    }

    /**
     * Turns the cursor's line into an unchecked task. List items keep their marker
     * ("- text" -> "- [ ] text"); anything else becomes a new bullet task.
     * Indentation and blockquote prefixes are preserved.
     */
    private createCheckboxAtCursor(editor: Editor) {
        const cursor = editor.getCursor();
        const lineText = editor.getLine(cursor.line);

        const prefix = lineText.match(/^\s*(?:>\s*)*/)![0];
        const rest = lineText.slice(prefix.length);
        const listMarker = rest.match(/^(?:[-*+]|\d+[.)])\s+/);

        const insertAt = prefix.length + (listMarker ? listMarker[0].length : 0);
        const insertion = listMarker ? '[ ] ' : '- [ ] ';

        editor.replaceRange(
            insertion,
            { line: cursor.line, ch: insertAt },
            { line: cursor.line, ch: insertAt }
        );

        // Keep the cursor in the same spot relative to the text
        if (cursor.ch >= insertAt) {
            editor.setCursor({ line: cursor.line, ch: cursor.ch + insertion.length });
        }
    }

    /**
     * Advances the checkbox on the cursor's line to the next state, in place; if the
     * line has no checkbox yet, creates one instead. Operates on the editor text
     * rather than the DOM, so it works in Live Preview and Source mode alike and
     * leaves the cursor where it was. Uses the custom cycle when enabled; otherwise
     * the default unchecked <-> checked toggle.
     */
    private cycleCheckboxAtCursor(editor: Editor) {
        const cursor = editor.getCursor();
        const lineText = editor.getLine(cursor.line);

        const marker = taskMarker(lineText);
        if (!marker) {
            this.createCheckboxAtCursor(editor);
            return;
        }

        const cycle = this.settings.cycleEnabled && this.settings.cycleStates.length >= 2
            ? this.settings.cycleStates
            : DEFAULT_SETTINGS.cycleStates;

        const nextSymbol = getNextCycleSymbol(marker.symbol, cycle);
        const ch = marker.offset;

        editor.replaceRange(
            nextSymbol,
            { line: cursor.line, ch },
            { line: cursor.line, ch: ch + 1 }
        );
    }

    /**
     * Central method to show the checkbox style menu
     * Used by all trigger methods: long-press, right-click, and hotkey
     * 
     * @param view - The CodeMirror EditorView
     * @param target - The checkbox DOM element to show menu for
     * @param pos - Document position of the checkbox line
     * @param triggeredBy - How the menu was activated
     */
    public showCheckboxMenu(
        view: EditorView, 
        target: HTMLElement, 
        pos: number,
        triggeredBy: 'long-press' | 'right-click' | 'hotkey'
    ) {
        try {
            // Verify this is actually a checkbox line in the document
            const line = view.state.doc.lineAt(pos);
            if (!this.isCheckboxLine(line.text)) return;

            // Provide haptic feedback for successful activation
            if (this.settings.enableHapticFeedback) {
                triggerHapticFeedback(75);
            }

            // Hide any existing widget first
            view.dispatch({ effects: hideWidgetEffect.of(undefined) });
            
            // Create overlay to intercept clicks on the original checkbox
            const overlayManager = view.state.field(checkboxWidgetState).overlayManager;
            overlayManager.create(target);

            // Show the style menu widget
            view.dispatch({
                effects: showWidgetEffect.of({ pos, target, view, triggeredBy })
            });
        } catch (error) {
            console.error('Error showing checkbox menu:', error);
        }
    }

    /**
     * Opens the checkbox style menu at the current cursor position
     * Called when user triggers the hotkey command
     *
     * `view` is typed as the honest union Obsidian's editorCallback actually
     * provides (MarkdownView | MarkdownFileInfo), matching registerCommands()'s
     * call site - but it's unused here: `editor` alone is enough (see below),
     * and it's always present, unlike MarkdownFileInfo.editor which is optional.
     */
    private openMenuAtCursor(editor: Editor, view: MarkdownView | MarkdownFileInfo) {
        const cursor = editor.getCursor();
        const line = editor.getLine(cursor.line);
        
        // Check if current line contains a checkbox
        if (!this.isCheckboxLine(line)) {
            new Notice('No checkbox found on current line');
            return;
        }
        
        // Get the CodeMirror EditorView. `editor` and `view.editor` are the same
        // instance here; `editor` is used since it's guaranteed present, sidestepping
        // MarkdownFileInfo.editor's optionality for no behavioral difference.
        const editorView = (editor as EditorWithCM).cm;
        if (!editorView) {
            new Notice('Unable to access editor view');
            return;
        }
        
        // Get the line position
        const linePos = editor.posToOffset({ line: cursor.line, ch: 0 });
        
        // Find the checkbox element
        const checkboxElement = this.findCheckboxElementAtPos(editorView, linePos);
        if (!checkboxElement) {
            new Notice('Unable to locate checkbox element');
            return;
        }
        
        // Use hotkey trigger
        this.showCheckboxMenu(editorView, checkboxElement, linePos, 'hotkey');
    }

    /**
     * Finds the checkbox DOM element at a given document position
     */
    private findCheckboxElementAtPos(view: EditorView, pos: number): HTMLElement | null {
        const domAtPos = view.domAtPos(pos);
        let container = domAtPos.node as HTMLElement;
        
        // Traverse up to find the line container
        while (container && !container.classList?.contains('cm-line')) {
            container = container.parentElement as HTMLElement;
        }
        
        if (!container) return null;
        
        // Find the checkbox within this line
        const checkbox = container.querySelector('.task-list-item-checkbox');
        return checkbox as HTMLElement | null;
    }

    /**
     * Public API: Get list of currently enabled checkbox styles
     * Uses caching for performance since this is called frequently during menu rendering
     */
    getEnabledStyles(): Array<{ symbol: string; description: string; enabled: boolean }> {
        if (!this.cachedEnabledStyles) {
            this.cachedEnabledStyles = this.checkboxStyles.filter(style => style.enabled);
        }
        return this.cachedEnabledStyles;
    }

    /**
     * Updates internal style definitions based on current settings
     * Invalidates cache to ensure fresh data on next access
     */
    private updateCheckboxStyles() {
        this.checkboxStyles.forEach(style => {
            style.enabled = this.settings.styles[style.symbol] ?? false;
        });
        
        // Force cache refresh on next access
        this.cachedEnabledStyles = null;
    }

    /**
     * Registers all CodeMirror extensions with the editor
     * Order matters: state fields must be registered before plugins that use them
     */
    private registerEditorExtensions() {
        this.registerEditorExtension([
            checkboxWidgetState,              // Manages widget lifecycle
            checkboxViewPlugin,               // Handles user interactions
            pluginInstanceField.init(() => this)  // Provides plugin access to extensions
        ]);
    }

    /**
     * Persists settings to disk with validation and cache invalidation
     * Clamps numeric values to prevent invalid configurations
     */
    async saveSettings() {
        // Ensure duration values are within valid ranges
        this.settings.longPressDuration = Math.max(100, Math.min(1000, this.settings.longPressDuration));
        this.settings.touchLongPressDuration = Math.max(200, Math.min(1500, this.settings.touchLongPressDuration));
        this.settings.cycleStates = this.sanitizeCycleStates(this.settings.cycleStates);
        
        await this.saveData(this.settings);
        this.updateCheckboxStyles(); // Apply changes and invalidate cache
    }

    /**
     * Loads settings from disk with comprehensive validation
     * Provides fallback values for missing or invalid data
     */
    async loadSettings() {
        // Whatever is on disk is untrusted: type it as unknown so every field has to
        // go through a validator below before it can become a real setting
        const data = (await this.loadData()) as Partial<Record<keyof CheckboxStyleSettings, unknown>> | null;
        this.settings = {
            ...DEFAULT_SETTINGS,
            ...data,
            // Validate each setting individually with proper fallbacks
            styles: this.validateStylesObject(data?.styles),
            triggerMethod: this.validateTriggerMethod(data?.triggerMethod),
            longPressDuration: this.validateDuration(data?.longPressDuration, 100, 1000, 350),
            touchLongPressDuration: this.validateDuration(data?.touchLongPressDuration, 200, 1500, 500),
            enableHapticFeedback: this.validateBoolean(data?.enableHapticFeedback, true),
            enableTasksCompatibility: this.validateBoolean(data?.enableTasksCompatibility, false),
            hasShownTasksNotice: this.validateBoolean(data?.hasShownTasksNotice, false),
            cycleEnabled: this.validateBoolean(data?.cycleEnabled, false),
            cycleStates: this.sanitizeCycleStates(data?.cycleStates)
        };
    }

    /**
     * Validates the click-cycle symbol list: keeps only single-character strings,
     * drops duplicates (first occurrence wins), and falls back to the default
     * two-state cycle if fewer than 2 valid, unique symbols remain.
     */
    private sanitizeCycleStates(value: unknown): string[] {
        if (!Array.isArray(value)) return [...DEFAULT_SETTINGS.cycleStates];

        const seen = new Set<string>();
        const cleaned: string[] = [];
        for (const item of value) {
            if (typeof item !== 'string' || item.length !== 1) continue;
            if (seen.has(item)) continue;
            seen.add(item);
            cleaned.push(item);
        }

        return cleaned.length >= 2 ? cleaned : [...DEFAULT_SETTINGS.cycleStates];
    }

    /**
     * Validates the trigger method setting
     * Ensures only valid values are used
     */
    private validateTriggerMethod(value: unknown): 'long-press' | 'right-click' | 'both' {
        if (value === 'long-press' || value === 'right-click' || value === 'both') {
            return value;
        }
        return DEFAULT_SETTINGS.triggerMethod;
    }

    /** Returns the value if it's a real boolean, otherwise the fallback */
    private validateBoolean(value: unknown, fallback: boolean): boolean {
        return typeof value === 'boolean' ? value : fallback;
    }

    /**
     * Validates numeric duration settings with range checking
     * Returns default value if input is invalid or out of range
     */
    private validateDuration(value: unknown, min: number, max: number, defaultValue: number): number {
        const num = typeof value === 'number' ? value : parseInt(String(value), 10);
        return !isNaN(num) && num >= min && num <= max ? num : defaultValue;
    }

    /**
     * Validates the styles configuration object
     * Ensures all known styles have boolean values, provides defaults for missing styles
     */
    private validateStylesObject(styles: unknown): { [symbol: string]: boolean } {
        if (!styles || typeof styles !== 'object') {
            return DEFAULT_SETTINGS.styles;
        }
        
        const source = styles as Record<string, unknown>;
        const validated: { [symbol: string]: boolean } = {};
        CHECKBOX_STYLES.forEach(style => {
            validated[style.symbol] = typeof source[style.symbol] === 'boolean' ? 
                (source[style.symbol] as boolean) : DEFAULT_SETTINGS.styles[style.symbol];
        });
        
        return validated;
    }

    /**
     * Public API: Check if a line of text contains a checkbox
     * Used by interaction handlers to validate targets
     */
    public isCheckboxLine(line: string): boolean {
        return taskMarker(line) !== null;
    }
}

/**
 * SETTINGS TAB CLASS
 * Provides the user interface for configuring plugin behavior
 * Integrates with Obsidian's settings system and provides live preview
 */
class CheckboxStyleSettingTab extends PluginSettingTab {
    private openPickerIndex: number | null = null; // Which cycle slot's picker is currently open, if any
    private cycleContainerEl: HTMLElement | null = null; // The cycle editor's container (for rebuilds and chip updates)
    private styleToggles = new Map<string, ToggleComponent>(); // Live style toggles, so Reset can update them in place

    constructor(app: App, private plugin: CheckboxStyleMenuPlugin) {
        super(app, plugin);
    }

    /**
     * Declarative settings layout (Obsidian 1.13+).
     *
     * Obsidian calls this once when the tab is registered (for settings search)
     * and again on each render, so it must stay free of side effects: anything
     * that changes state or shows a Notice lives in a `render` callback instead,
     * which only runs when that row is actually drawn.
     */
    getSettingDefinitions(): SettingDefinitionItem[] {
        const longPressEnabled = () => this.plugin.settings.triggerMethod !== 'right-click';

        return [
            {
                name: 'Menu trigger method',
                desc: 'Choose how to open the checkbox style menu.',
                control: {
                    type: 'dropdown',
                    key: 'triggerMethod',
                    options: {
                        'both': 'Both (Long-press + Right-click)',
                        'long-press': 'Long-press only',
                        'right-click': 'Right-click only'
                    }
                }
            },
            // Duration settings only matter when long-press is a way to open the menu
            {
                name: 'Long-press duration (Desktop)',
                desc: 'Hold a checkbox this long to open its style menu.',
                visible: longPressEnabled,
                control: {
                    type: 'slider',
                    key: 'longPressDuration',
                    min: 100,
                    max: 1000,
                    step: 50,
                    displayFormat: (value) => `${value} ms`
                }
            },
            {
                name: 'Long-press duration (Mobile)',
                desc: 'Hold a checkbox this long to open its style menu.',
                visible: longPressEnabled,
                control: {
                    type: 'slider',
                    key: 'touchLongPressDuration',
                    min: 200,
                    max: 1500,
                    step: 50,
                    displayFormat: (value) => `${value} ms`
                }
            },
            {
                name: 'Enable haptic feedback',
                desc: 'Provide haptic feedback when long pressing checkboxes on mobile.',
                control: { type: 'toggle', key: 'enableHapticFeedback' }
            },
            // Each page below is a navigable row on the main settings page, with a short
            // live summary on the right (displayValue is re-evaluated on each render)
            {
                type: 'page',
                name: 'Menu styles',
                desc: 'Choose which checkbox styles appear in the menu.',
                displayValue: () => {
                    const shown = CHECKBOX_STYLES.filter(style => this.plugin.settings.styles[style.symbol]).length;
                    return `${shown} of ${CHECKBOX_STYLES.length}`;
                },
                items: [
                    {
                        type: 'group',
                        heading: 'Basic',
                        items: CHECKBOX_STYLES.slice(0, 6).map(style => this.styleToggleDefinition(style))
                    },
                    {
                        type: 'group',
                        heading: 'Extras',
                        items: CHECKBOX_STYLES.slice(6).map(style => this.styleToggleDefinition(style))
                    },
                    {
                        name: 'Reset all checkbox style selections to default',
                        render: (setting) => {
                            setting.addButton(button => button
                                .setButtonText('Reset')
                                .onClick(async () => {
                                    this.plugin.settings.styles = { ...DEFAULT_SETTINGS.styles };
                                    await this.plugin.saveSettings();
                                    // Update the visible toggles in place - no full re-render needed
                                    this.styleToggles.forEach((toggle, symbol) => {
                                        toggle.setValue(this.plugin.settings.styles[symbol] ?? false);
                                    });
                                    new Notice('Checkbox styles reset to default');
                                }));
                        }
                    }
                ]
            },
            // Click-to-cycle override. Off by default so plain clicks keep Obsidian's
            // native [ ] <-> [x] toggle. Editor (Live Preview / Source) only.
            {
                type: 'page',
                name: 'Custom checkbox cycle',
                desc: 'What clicking a checkbox cycles through.',
                displayValue: () => this.plugin.settings.cycleEnabled
                    ? `On \u00b7 ${this.plugin.settings.cycleStates.length} states`
                    : 'Off',
                items: [
                    {
                        name: 'Enable custom cycle',
                        desc: 'Override what clicking a checkbox cycles through, instead of the default unchecked \u2194 checked toggle.',
                        control: { type: 'toggle', key: 'cycleEnabled' }
                    },
                    {
                        name: 'Cycle',
                        desc: 'Tap a state to change it. Tap + to add another. A state can only appear once in the cycle.',
                        visible: () => this.plugin.settings.cycleEnabled,
                        render: (setting) => this.renderCycleEditor(setting)
                    }
                ]
            },
            {
                type: 'page',
                name: 'Advanced',
                desc: 'Plugin compatibility options.',
                items: [
                    {
                        type: 'group',
                        heading: 'Plugin compatibility',
                        items: [
                            {
                                name: 'Tasks plugin status',
                                render: (setting) => this.renderTasksStatus(setting)
                            },
                            {
                                name: 'Enable Tasks plugin integration',
                                desc: 'Allows Tasks to add done dates when a checkbox is marked complete via the Checkbox Style Menu.',
                                // Only offered when the Tasks plugin is actually installed
                                visible: () => getTasksCompatibilityUIInfo(this.app).showToggle,
                                control: { type: 'toggle', key: 'enableTasksCompatibility' }
                            }
                        ]
                    }
                ]
            },
            {
                type: 'page',
                name: 'About',
                desc: "What's new, help and support.",
                displayValue: () => this.plugin.manifest.version,
                items: [
                    {
                        type: 'group',
                        heading: `What's new in Checkbox Style Menu ${this.plugin.manifest.version}`,
                        // Nothing to show for a build that has no summary file for its version
                        visible: () => this.getWhatsNew() !== '',
                        items: [
                            {
                                name: "What's new",
                                render: (setting) => this.renderWhatsNew(setting)
                            }
                        ]
                    },
                    {
                        type: 'group',
                        items: [
                            this.aboutLinkDefinition(
                                'Documentation',
                                'How to use Checkbox Style Menu, on GitHub.',
                                'GitHub',
                                () => `${REPO_URL}#readme`
                            ),
                            this.aboutLinkDefinition(
                                'Found a bug?',
                                'Post it on GitHub. The plugin and Obsidian versions are filled in for you.',
                                'Post an issue',
                                () => this.buildBugReportUrl()
                            ),
                            this.aboutLinkDefinition(
                                'Have an idea?',
                                'Suggest a feature or an improvement on GitHub.',
                                'Suggest a feature',
                                () => this.buildFeatureRequestUrl()
                            ),
                            this.aboutLinkDefinition(
                                'Support Checkbox Style Menu',
                                'Checkbox Style Menu is free. A coffee keeps it going.',
                                'Support on Ko-fi',
                                () => SUPPORT_URL,
                                true
                            )
                        ]
                    }
                ]
            }
        ];
    }

    /**
     * Persists a control change. Goes through saveSettings() (not a bare
     * saveData) so range clamping and the live style cache refresh still happen.
     */
    async setControlValue(key: string, value: unknown): Promise<void> {
        (this.plugin.settings as unknown as Record<string, unknown>)[key] = value;
        await this.plugin.saveSettings();

        // Some rows show/hide based on these values - re-evaluate in place
        if (key === 'triggerMethod' || key === 'cycleEnabled') {
            this.refreshDomState();
        }
        if (key === 'enableTasksCompatibility') {
            new Notice(value ? 'Tasks integration enabled!' : 'Tasks integration disabled.');
        }
    }

    /**
     * Renders the Tasks plugin status row. Also reconciles the saved setting with
     * whether Tasks is actually installed, which is why it lives in a render
     * callback: it can show a Notice and save, and must only do that when the
     * Advanced page is opened - never at plugin startup.
     */
    private renderTasksStatus(setting: Setting): void {
        const { wasChanged } = validateAndFixCompatibilitySettings(
            this.plugin.settings,
            this.app
        );

        if (wasChanged) {
            void this.plugin.saveSettings();
            new Notice(
                'Tasks plugin compatibility has been disabled because Tasks plugin is not detected.'
            );
        }

        const uiInfo = getTasksCompatibilityUIInfo(this.app);
        setting.setName(uiInfo.statusMessage).setDesc(uiInfo.detailMessage);
    }

    /** The short summary baked in at build time for this version ('' if there isn't one) */
    private getWhatsNew(): string {
        return (typeof __WHATS_NEW__ === 'string' ? __WHATS_NEW__ : '').trim();
    }

    /**
     * Renders the "What's new" summary as markdown into a full-width card inside
     * its settings row. Returns a cleanup that releases the render child.
     */
    private renderWhatsNew(setting: Setting): () => void {
        const notes = this.getWhatsNew();
        setting.settingEl.addClass('checkbox-style-menu-about-notes');
        const card = setting.settingEl.createDiv({ cls: 'checkbox-style-menu-about-card markdown-rendered' });

        const renderChild = new MarkdownRenderChild(card);
        this.plugin.addChild(renderChild);
        MarkdownRenderer.render(this.app, notes, card, '', renderChild)
            .catch(() => card.setText(notes)); // Plain text beats an empty card

        return () => this.plugin.removeChild(renderChild);
    }

    /**
     * A row with a name, a description and one button that opens a link.
     * The URL is built when the button is clicked, so it can include live details
     * (like the Obsidian version). `highlight` gives the button the accent color.
     */
    private aboutLinkDefinition(
        name: string,
        desc: string,
        buttonText: string,
        getUrl: () => string,
        highlight = false
    ): SettingDefinition {
        return {
            name,
            desc,
            render: (setting) => {
                setting.addButton(button => {
                    button
                        .setButtonText(buttonText)
                        .onClick(() => {
                            window.open(getUrl(), '_blank');
                        });
                    if (highlight) button.setCta();
                });
            }
        };
    }

    /** A new-issue link with the versions and platform already filled in */
    private buildBugReportUrl(): string {
        const body = [
            '**What happened?**',
            '',
            '',
            '**What did you expect to happen?**',
            '',
            '',
            '**Steps to reproduce**',
            '1. ',
            '',
            '---',
            `Checkbox Style Menu: ${this.plugin.manifest.version}`,
            `Obsidian: ${apiVersion}`,
            `Platform: ${this.describePlatform()}`
        ].join('\n');

        return `${REPO_URL}/issues/new?title=${encodeURIComponent('Bug: ')}&body=${encodeURIComponent(body)}`;
    }

    private buildFeatureRequestUrl(): string {
        const body = ['**What would you like to see?**', '', ''].join('\n');
        return `${REPO_URL}/issues/new?title=${encodeURIComponent('Feature request: ')}&body=${encodeURIComponent(body)}`;
    }

    private describePlatform(): string {
        if (Platform.isIosApp) return Platform.isTablet ? 'iPadOS' : 'iOS';
        if (Platform.isAndroidApp) return 'Android';
        if (Platform.isMacOS) return 'macOS';
        if (Platform.isWin) return 'Windows';
        if (Platform.isLinux) return 'Linux';
        return Platform.isMobile ? 'Mobile' : 'Desktop';
    }

    /**
     * Renders the click-to-cycle editor into its settings row: the cycle as one
     * sequence (state -> state -> ... -> + Add). Tapping a state opens a scroll-snap
     * picker to reassign it (reordering is just reassigning a slot, so there's no
     * separate drag/reorder UI); delete only appears at 3+ states.
     *
     * Add/remove/open-picker rebuild just this editor (see rebuildCycleEditor), so
     * the rest of the settings panel - and its scroll position - is never touched.
     */
    private renderCycleEditor(setting: Setting): () => void {
        setting.settingEl.addClass('checkbox-cycle-setting');
        const container = setting.settingEl.createDiv({ cls: 'checkbox-cycle-editor' });
        this.cycleContainerEl = container;
        this.rebuildCycleEditor();

        return () => {
            if (this.cycleContainerEl === container) this.cycleContainerEl = null;
        };
    }

    /** Re-renders only the cycle editor (sequence row + open picker, if any) */
    private rebuildCycleEditor(): void {
        const container = this.cycleContainerEl;
        if (!container) return;

        container.empty();
        this.renderCycleSequence(container);

        // Re-open the picker if one was open before this rebuild (e.g. after adding a state)
        if (this.openPickerIndex !== null && this.openPickerIndex < this.plugin.settings.cycleStates.length) {
            this.renderCyclePicker(container, this.openPickerIndex);
        }
    }

    /** Renders the cycle as one row: state, arrow, state, arrow, ..., + Add */
    private renderCycleSequence(container: HTMLElement): void {
        const cycle = this.plugin.settings.cycleStates;
        const row = container.createDiv({ cls: 'checkbox-cycle-sequence' });

        cycle.forEach((_, index) => {
            this.createCycleSlot(row, index);
            row.createSpan({ cls: 'checkbox-cycle-arrow', text: '\u2192' });
        });

        const addBtn = row.createEl('button', {
            cls: 'checkbox-cycle-add-button',
            text: '+ Add',
            attr: { type: 'button' }
        });
        addBtn.addEventListener('click', () => {
            void this.addCycleState();
        });
    }

    /** Appends the next unused style to the cycle and opens its picker */
    private async addCycleState(): Promise<void> {
        const usedSymbols = new Set(this.plugin.settings.cycleStates);
        const nextStyle = CHECKBOX_STYLES.find(s => !usedSymbols.has(s.symbol));
        if (!nextStyle) {
            new Notice('Every available style is already in this cycle');
            return;
        }

        this.plugin.settings.cycleStates.push(nextStyle.symbol);
        this.openPickerIndex = this.plugin.settings.cycleStates.length - 1;
        await this.plugin.saveSettings();
        this.rebuildCycleEditor(); // Re-render, then auto-opens the picker for the new slot
    }

    /** Removes the state at `index`, keeping any open picker pointed at the same logical slot */
    private async removeCycleState(index: number): Promise<void> {
        this.plugin.settings.cycleStates.splice(index, 1);
        if (this.openPickerIndex === index) {
            this.openPickerIndex = null;
        } else if (this.openPickerIndex !== null && this.openPickerIndex > index) {
            this.openPickerIndex -= 1; // Keep pointing at the same logical slot after the shift
        }
        await this.plugin.saveSettings();
        this.rebuildCycleEditor();
    }

    /**
     * One slot in the cycle sequence: a tappable chip showing the current state,
     * plus a delete button once there are 3+ states (deleting below 2 isn't allowed).
     */
    private createCycleSlot(container: HTMLElement, index: number): void {
        const cycle = this.plugin.settings.cycleStates;
        const slot = container.createDiv({ cls: 'checkbox-cycle-slot' });

        if (cycle.length >= 3) {
            const removeBtn = slot.createEl('button', {
                cls: 'checkbox-cycle-slot-remove',
                text: '\u00d7',
                attr: { type: 'button', 'aria-label': 'Remove this state' }
            });
            removeBtn.addEventListener('click', (event) => {
                event.stopPropagation(); // Don't also trigger the chip's open/close click below
                void this.removeCycleState(index);
            });
        }

        const chip = slot.createDiv({ cls: 'checkbox-cycle-chip' });
        chip.setAttribute('role', 'button');
        chip.setAttribute('tabindex', '0');
        chip.setAttribute('data-cycle-index', String(index));
        chip.toggleClass('is-open', this.openPickerIndex === index);

        const toggleOpen = () => {
            this.openPickerIndex = (this.openPickerIndex === index) ? null : index;
            this.rebuildCycleEditor();
        };
        chip.addEventListener('click', toggleOpen);
        chip.addEventListener('keydown', (event: KeyboardEvent) => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                toggleOpen();
            }
        });

        this.renderCycleChipContent(chip, cycle[index]);
    }

    /**
     * Renders (or re-renders) a slot chip's checkbox preview for the given symbol.
     *
     * The rendered <li> has no trailing <p>/text node at all - `li.innerHTML` is
     * just the bare `<input class="task-list-item-checkbox">`. So the extra space
     * to the right of the checkbox was never about hidden trailing content. The
     * actual cause: the `markdown-source-view mod-cm6 cm-s-obsidian` classes needed
     * for per-symbol theming (themes key a symbol's icon/color off data-task on the
     * <li>) were applied directly to the chip's own flex container - and those same
     * classes are exactly what a theme's own layout rules
     * target, which breaks the chip's own `display: flex; justify-content: center`
     * the same way it previously broke the ul/li. Fix: keep the theme classes off
     * the actual flex/centering container, and put them on an inner wrapper instead
     * - one that gets neutralized to a plain shrink-to-fit box via a high-specificity
     * stylesheet rule (see styles.css), same technique used on ul/li, so it stays in the ancestor chain for
     * theming purposes without contributing any size or spacing of its own.
     */
    private renderCycleChipContent(chip: HTMLElement, symbol: string): void {
        chip.empty();
        try {
            const themeWrapper = chip.createDiv({ cls: 'markdown-source-view mod-cm6 cm-s-obsidian' });
            const markdown = `- [${symbol}] `;
            const renderChild = new MarkdownRenderChild(themeWrapper);
            this.plugin.addChild(renderChild);
            MarkdownRenderer.render(this.app, markdown, themeWrapper, '', renderChild)
                .then(() => {
                    this.isolateChipCheckboxLayout(themeWrapper, symbol);
                })
                .catch(() => {
                    chip.empty();
                    chip.setText(`[${symbol}]`);
                });
        } catch {
            chip.setText(`[${symbol}]`);
        }
    }

    /**
     * Tags the theme-class wrapper, the rendered ul/li, and the checkbox <input> so
     * styles.css can force them into a centered, shrink-to-fit layout. The rules
     * live in the stylesheet (see the "Chip checkbox isolation" block there) rather
     * than as inline styles; the <input>'s own margin reset matters as much as the
     * ul/li display changes - see the comment above that rule for why.
     */
    private isolateChipCheckboxLayout(themeWrapper: HTMLElement, symbol: string): void {
        const ul = themeWrapper.querySelector('ul');
        const li = themeWrapper.querySelector('li');

        if (!ul || !li) {
            themeWrapper.empty();
            themeWrapper.setText(`[${symbol}]`);
            return;
        }

        // The wrapper itself carries the theme classes purely so data-task theming
        // resolves on the li below - those same classes are what fight our chip's
        // centering (see renderCycleChipContent), so the stylesheet neutralizes the
        // wrapper's own box too.
        themeWrapper.addClass('checkbox-cycle-chip-wrapper');
        ul.addClass('checkbox-cycle-chip-list');
        li.addClass('checkbox-cycle-chip-item');
        li.querySelector('input')?.addClass('checkbox-cycle-chip-checkbox');
    }

    /**
     * Renders the scroll-snap picker for one cycle slot, inline below the sequence
     * row. Offers every style not already used by another slot (a state can't
     * appear twice - the cycle-advance logic looks up "what's next" by the current
     * symbol's position, so a duplicate would make one occurrence unreachable).
     * Selection applies live as the list settles after scrolling, or immediately
     * on tapping an option; "Done" just collapses the picker back down.
     */
    private renderCyclePicker(container: HTMLElement, index: number): void {
        const cycle = this.plugin.settings.cycleStates;
        const usedElsewhere = new Set(cycle.filter((_, i) => i !== index));
        const options = CHECKBOX_STYLES.filter(s => !usedElsewhere.has(s.symbol));

        const picker = container.createDiv({ cls: 'checkbox-cycle-picker' });

        const header = picker.createDiv({ cls: 'checkbox-cycle-picker-header' });
        const doneBtn = header.createEl('button', {
            cls: 'checkbox-cycle-picker-done',
            text: 'Done',
            attr: { type: 'button' }
        });
        doneBtn.addEventListener('click', () => {
            this.openPickerIndex = null;
            this.rebuildCycleEditor();
        });

        if (options.length === 0) {
            picker.createEl('p', {
                cls: 'setting-item-description',
                text: 'Every available style is already used elsewhere in this cycle.'
            });
            return;
        }

        const viewport = picker.createDiv({ cls: 'checkbox-cycle-picker-viewport' });
        viewport.createDiv({ cls: 'checkbox-cycle-picker-band' }); // Positioned via CSS, purely visual
        viewport.createDiv({ cls: 'checkbox-cycle-picker-spacer' });

        const items: { el: HTMLElement; symbol: string }[] = [];
        options.forEach(style => {
            const item = viewport.createDiv({ cls: 'checkbox-cycle-picker-item' });
            try {
                const markdown = `- [${style.symbol}] ${style.description}`;
                const renderChild = new MarkdownRenderChild(item);
                this.plugin.addChild(renderChild);
                MarkdownRenderer.render(this.app, markdown, item, '', renderChild)
                    .catch(() => {
                        item.empty();
                        item.setText(`[${style.symbol}] ${style.description}`);
                    });
            } catch {
                item.setText(`[${style.symbol}] ${style.description}`);
            }

            item.addEventListener('click', () => {
                void this.applyCyclePickerSelection(index, style.symbol, items, item, true);
            });

            items.push({ el: item, symbol: style.symbol });
        });

        viewport.createDiv({ cls: 'checkbox-cycle-picker-spacer' });

        let settleTimer: number | undefined;
        viewport.addEventListener('scroll', () => {
            window.clearTimeout(settleTimer);
            settleTimer = window.setTimeout(() => {
                const centerY = viewport.scrollTop + viewport.clientHeight / 2;
                let closest = items[0];
                let closestDistance = Infinity;
                for (const entry of items) {
                    const mid = entry.el.offsetTop + entry.el.clientHeight / 2;
                    const distance = Math.abs(mid - centerY);
                    if (distance < closestDistance) {
                        closestDistance = distance;
                        closest = entry;
                    }
                }
                void this.applyCyclePickerSelection(index, closest.symbol, items, closest.el, false);
            }, 120);
        }, { passive: true });

        // Open already centered on the slot's current value, no scroll animation
        window.requestAnimationFrame(() => {
            const current = items.find(entry => entry.symbol === cycle[index]) ?? items[0];
            current.el.scrollIntoView({ block: 'center' });
            this.markCenteredPickerItem(items, current.el);
        });
    }

    /**
     * Applies a picker selection: updates settings, the highlighted item, and the
     * corresponding chip in the sequence row above - without rebuilding the cycle
     * editor, so the picker stays open and scroll position isn't disturbed.
     */
    private async applyCyclePickerSelection(
        index: number,
        symbol: string,
        items: { el: HTMLElement; symbol: string }[],
        selectedEl: HTMLElement,
        smoothScroll: boolean
    ): Promise<void> {
        if (this.plugin.settings.cycleStates[index] === symbol) {
            this.markCenteredPickerItem(items, selectedEl);
            return; // No change - avoid an unnecessary save
        }

        this.plugin.settings.cycleStates[index] = symbol;
        await this.plugin.saveSettings();

        this.markCenteredPickerItem(items, selectedEl);

        const chip = this.cycleContainerEl?.querySelector(
            `.checkbox-cycle-chip[data-cycle-index="${index}"]`
        ) as HTMLElement | null;
        if (chip) this.renderCycleChipContent(chip, symbol);

        if (smoothScroll) {
            selectedEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }
    }

    /** Marks exactly one picker item as the centered/selected one */
    private markCenteredPickerItem(items: { el: HTMLElement }[], selectedEl?: HTMLElement): void {
        items.forEach(entry => entry.el.toggleClass('is-centered', entry.el === selectedEl));
    }

    /**
     * Definition for one style's toggle. The name is plain text for settings
     * search; the render callback swaps in the live-rendered checkbox preview.
     */
    private styleToggleDefinition(style: typeof CHECKBOX_STYLES[number]): SettingDefinition {
        return {
            name: `${style.description} [${style.symbol}]`,
            render: (setting) => this.renderStyleToggle(setting, style)
        };
    }

    /**
     * Renders a toggle for an individual checkbox style, using Obsidian's markdown
     * renderer for a visual preview of the actual checkbox (falls back to plain
     * text if rendering fails). Returns a cleanup that releases the render child.
     */
    private renderStyleToggle(setting: Setting, style: typeof CHECKBOX_STYLES[number]): () => void {
        const fallbackName = `${style.description} [${style.symbol}]`;
        setting.settingEl.addClass('checkbox-style-toggle-row'); // Compact, vertically centered (see styles.css)

        const nameContainer = createDiv();
        nameContainer.className = 'setting-item-name markdown-source-view mod-cm6 cm-s-obsidian';

        const renderChild = new MarkdownRenderChild(nameContainer);
        this.plugin.addChild(renderChild);

        const nameFragment = createFragment();
        nameFragment.appendChild(nameContainer);
        setting.setName(nameFragment);

        MarkdownRenderer.render(this.app, `- [${style.symbol}] ${style.description}`, nameContainer, '', renderChild)
            .catch(() => setting.setName(fallbackName));

        setting.addToggle(toggle => {
            this.styleToggles.set(style.symbol, toggle);
            toggle
                .setValue(this.plugin.settings.styles[style.symbol] ?? false)
                .onChange(async (value) => {
                    this.plugin.settings.styles[style.symbol] = value;

                    // Update internal state immediately for consistency
                    const styleObj = this.plugin.checkboxStyles.find(s => s.symbol === style.symbol);
                    if (styleObj) styleObj.enabled = value;

                    await this.plugin.saveSettings();
                });
        });

        return () => {
            this.plugin.removeChild(renderChild);
            this.styleToggles.delete(style.symbol);
        };
    }
}

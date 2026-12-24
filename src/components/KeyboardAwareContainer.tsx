import React, {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Dimensions,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  ScrollViewProps,
  StyleProp,
  StyleSheet,
  TextInput,
  View,
  ViewStyle,
} from 'react-native';

export type Measurable = {
  measureInWindow: (
    callback: (x: number, y: number, width: number, height: number) => void,
  ) => void;
};

export interface KeyboardMetricsInput {
  viewportTop: number;
  viewportHeight: number;
  keyboardScreenY: number | null;
  keyboardHeight: number;
  extraScrollHeight: number;
}

export interface KeyboardMetricsResult {
  visibleBottom: number;
  overlap: number;
  availableHeight: number;
  bottomPadding: number;
}

/**
 * Pure geometry helper computing how much of a viewport is obscured by the soft keyboard
 * without double-padding when Android already resized the window (`adjustResize`).
 */
export function computeKeyboardLayoutMetrics({
  viewportTop,
  viewportHeight,
  keyboardScreenY,
  keyboardHeight,
  extraScrollHeight,
}: KeyboardMetricsInput): KeyboardMetricsResult {
  const viewportBottom = viewportTop + viewportHeight;
  const keyboardVisible =
    (typeof keyboardHeight === 'number' && keyboardHeight > 0) ||
    (typeof keyboardScreenY === 'number' && keyboardScreenY > 0);

  if (!keyboardVisible) {
    return {
      visibleBottom: viewportBottom,
      overlap: 0,
      availableHeight: Math.max(0, Math.round(viewportHeight)),
      bottomPadding: 0,
    };
  }

  let visibleBottom = viewportBottom;
  if (typeof keyboardScreenY === 'number' && keyboardScreenY > 0) {
    visibleBottom = Math.min(viewportBottom, keyboardScreenY);
  } else if (typeof keyboardHeight === 'number' && keyboardHeight > 0) {
    const screenHeight = Dimensions.get('window')?.height || viewportBottom;
    visibleBottom = Math.min(viewportBottom, Math.max(viewportTop, screenHeight - keyboardHeight));
  }

  const overlap = Math.max(0, Math.round(viewportBottom - visibleBottom));
  const availableHeight = Math.max(0, Math.round(visibleBottom - viewportTop));
  const cushion = Math.max(0, Math.round(extraScrollHeight));
  // Add cushion even when overlap is 0 (e.g. Android adjustResize) so the bottom-most
  // multiline notes box and its submit button always have room to scroll clearly into view.
  const bottomPadding = overlap + cushion;

  return {
    visibleBottom,
    overlap,
    availableHeight,
    bottomPadding,
  };
}

/**
 * Computes the vertical scroll delta needed so a focused input [inputTop, inputTop + inputHeight]
 * is never hidden behind the soft keyboard or clipped above the viewport top.
 */
export function computeScrollDeltaForInput(
  inputTop: number,
  inputHeight: number,
  viewportTop: number,
  visibleBottom: number,
  extraScrollHeight: number,
): number {
  const safeTop = viewportTop + Math.min(20, extraScrollHeight);
  const safeBottom = visibleBottom - extraScrollHeight;
  const inputBottom = inputTop + inputHeight;

  if (inputBottom > safeBottom) {
    return inputBottom - safeBottom;
  }
  if (inputTop < safeTop) {
    return inputTop - safeTop;
  }
  return 0;
}

const FocusContext = createContext({
  reveal: (_target?: Measurable | null) => {},
  availableHeight: 360,
  keyboardVisible: false,
});

export const useKeyboardField = () => useContext(FocusContext);

/**
 * Live soft-keyboard height hook for custom sticky bars and Android Modal sheets.
 * Handles show, frame changes (e.g. emoji/toolbar toggle), and hide cleanly.
 */
export function useKeyboardHeight(): { height: number; screenY: number | null; visible: boolean } {
  const [state, setState] = useState<{ height: number; screenY: number | null; visible: boolean }>({
    height: 0,
    screenY: null,
    visible: false,
  });

  useEffect(() => {
    if (!Keyboard || typeof Keyboard.addListener !== 'function') return;

    const handleFrame = (event: { endCoordinates?: { height?: number; screenY?: number } }) => {
      const h = Math.max(0, Math.round(event?.endCoordinates?.height || 0));
      const sy =
        typeof event?.endCoordinates?.screenY === 'number' && event.endCoordinates.screenY > 0
          ? event.endCoordinates.screenY
          : null;
      setState((prev) =>
        prev.height === h && prev.screenY === sy && prev.visible === (h > 0)
          ? prev
          : { height: h, screenY: sy, visible: h > 0 },
      );
    };

    const handleHide = () => {
      setState((prev) =>
        prev.height === 0 && prev.screenY === null && !prev.visible
          ? prev
          : { height: 0, screenY: null, visible: false },
      );
    };

    const subs =
      Platform.OS === 'ios'
        ? [
            Keyboard.addListener('keyboardWillShow', handleFrame),
            Keyboard.addListener('keyboardWillChangeFrame', handleFrame),
            Keyboard.addListener('keyboardWillHide', handleHide),
          ]
        : [
            Keyboard.addListener('keyboardDidShow', handleFrame),
            Keyboard.addListener('keyboardDidChangeFrame', handleFrame),
            Keyboard.addListener('keyboardDidHide', handleHide),
          ];

    return () => {
      subs.forEach((s) => s?.remove?.());
    };
  }, []);

  return state;
}

export interface KeyboardSafeModalViewProps {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  extraOffset?: number;
}

/**
 * Keyboard-safe wrapper for React Native `<Modal>` overlays on BOTH iOS and Android.
 *
 * On Android (especially Android 15/16 edge-to-edge), `<Modal>` runs in a separate native
 * window where `KeyboardAvoidingView` with `behavior={undefined}` does nothing and bottom
 * sheets / notes textareas get covered by the soft keyboard. This wrapper measures the exact
 * modal-to-keyboard overlap so it lifts cleanly without ever double-padding.
 */
export function KeyboardSafeModalView({
  children,
  style,
  extraOffset = 0,
}: KeyboardSafeModalViewProps) {
  const containerRef = useRef<View>(null);
  const { height: kbHeight, screenY: kbScreenY, visible: kbVisible } = useKeyboardHeight();
  const [androidOverlap, setAndroidOverlap] = useState(0);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    if (!kbVisible || kbHeight <= 0) {
      setAndroidOverlap(0);
      return;
    }

    const raf = requestAnimationFrame(() => {
      if (containerRef.current && typeof containerRef.current.measureInWindow === 'function') {
        containerRef.current.measureInWindow((_x, y, _w, h) => {
          const bottom = y + h;
          let overlap = kbHeight;
          if (typeof kbScreenY === 'number' && kbScreenY > 0 && h > 0) {
            const measured = Math.round(bottom - kbScreenY);
            // If Android did not resize the modal window, measured ~ kbHeight;
            // if Android already resized it, measured <= 8 so avoid double-padding.
            overlap = measured > 8 ? Math.max(measured, Math.min(kbHeight, measured + 12)) : 0;
          }
          setAndroidOverlap(Math.max(0, overlap + extraOffset));
        });
      } else {
        setAndroidOverlap(Math.max(0, kbHeight + extraOffset));
      }
    });

    return () => cancelAnimationFrame(raf);
  }, [kbVisible, kbHeight, kbScreenY, extraOffset]);

  if (Platform.OS === 'ios') {
    return (
      <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={extraOffset} style={style}>
        {children}
      </KeyboardAvoidingView>
    );
  }

  return (
    <View
      ref={containerRef}
      style={[style, androidOverlap > 0 ? { paddingBottom: androidOverlap } : null]}
    >
      {children}
    </View>
  );
}

export interface KeyboardAwareContainerProps extends ScrollViewProps {
  extraScrollHeight?: number;
}

export interface KeyboardAwareContainerRef {
  scrollTo: (options: { x?: number; y?: number; animated?: boolean }) => void;
  scrollToEnd: (options?: { animated?: boolean }) => void;
  getScrollView: () => ScrollView | null;
}

export const KeyboardAwareContainer = forwardRef<
  KeyboardAwareContainerRef,
  KeyboardAwareContainerProps
>(function KeyboardAwareContainer(
  {
    children,
    extraScrollHeight = 44,
    contentContainerStyle,
    style,
    onScroll,
    onLayout,
    onContentSizeChange,
    ...props
  },
  ref,
) {
  const scroll = useRef<ScrollView>(null);
  const viewport = useRef<View>(null);
  const focused = useRef<Measurable | null>(null);
  const offset = useRef(0);
  const keyboardTop = useRef<number | null>(null);
  const keyboardHeightRef = useRef(0);
  const frame = useRef<number | null>(null);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const measuredOnce = useRef(false);
  const [bottomPadding, setBottomPadding] = useState(0);
  const [availableHeight, setAvailableHeight] = useState(360);
  const [keyboardVisible, setKeyboardVisible] = useState(false);

  const performScrollToFocused = useCallback(
    (viewportTop: number, visibleBottom: number) => {
      if (keyboardHeightRef.current <= 0 && keyboardTop.current === null) return;
      const input = focused.current || (TextInput.State?.currentlyFocusedInput?.() as Measurable | null);
      if (!input || typeof input.measureInWindow !== 'function') return;
      input.measureInWindow((_ix: number, iy: number, _iw: number, ih: number) => {
        if (ih <= 0 && iy === 0) return;
        const delta = computeScrollDeltaForInput(
          iy,
          ih,
          viewportTop,
          visibleBottom,
          extraScrollHeight,
        );
        if (Math.abs(delta) > 1) {
          scroll.current?.scrollTo({
            y: Math.max(0, offset.current + delta),
            animated: true,
          });
        }
      });
    },
    [extraScrollHeight],
  );

  const reveal = useCallback(
    (target?: Measurable | null) => {
      if (target !== undefined) focused.current = target;
      const isKbOpen = keyboardHeightRef.current > 0 || keyboardTop.current !== null;
      if (!isKbOpen && measuredOnce.current && target === undefined) {
        return;
      }

      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(() => {
        frame.current = null;
        viewport.current?.measureInWindow((_x, y, _w, height) => {
          measuredOnce.current = true;
          const metrics = computeKeyboardLayoutMetrics({
            viewportTop: y,
            viewportHeight: height,
            keyboardScreenY: keyboardTop.current,
            keyboardHeight: keyboardHeightRef.current,
            extraScrollHeight,
          });
          setBottomPadding((prev) =>
            Math.abs(prev - metrics.bottomPadding) >= 1 ? metrics.bottomPadding : prev,
          );
          setAvailableHeight((prev) =>
            Math.abs(prev - metrics.availableHeight) >= 1 ? metrics.availableHeight : prev,
          );
          if (keyboardHeightRef.current > 0 || keyboardTop.current !== null) {
            performScrollToFocused(y, metrics.visibleBottom);
          }
        });
      });
    },
    [extraScrollHeight, performScrollToFocused],
  );

  // Post-layout follow-up scroll: once `bottomPadding` expands the ScrollView content,
  // re-scroll the focused input into view so bottom notes fields are NEVER clamped short.
  useEffect(() => {
    if (!keyboardVisible || bottomPadding <= 0) return;
    if (retryTimer.current) clearTimeout(retryTimer.current);
    retryTimer.current = setTimeout(() => {
      retryTimer.current = null;
      reveal();
    }, Platform.OS === 'android' ? 85 : 35);
    return () => {
      if (retryTimer.current) {
        clearTimeout(retryTimer.current);
        retryTimer.current = null;
      }
    };
  }, [bottomPadding, keyboardVisible, reveal]);

  useImperativeHandle(ref, () => ({
    scrollTo: (options) => scroll.current?.scrollTo(options),
    scrollToEnd: (options) => scroll.current?.scrollToEnd(options),
    getScrollView: () => scroll.current,
  }));

  useEffect(() => {
    if (!Keyboard || typeof Keyboard.addListener !== 'function') return;

    const handleShowOrChange = (event: {
      endCoordinates?: { screenY?: number; height?: number };
    }) => {
      const h = Math.max(0, Math.round(event?.endCoordinates?.height || 0));
      const sy =
        typeof event?.endCoordinates?.screenY === 'number' && event.endCoordinates.screenY > 0
          ? event.endCoordinates.screenY
          : null;
      keyboardHeightRef.current = h;
      keyboardTop.current = sy;
      setKeyboardVisible(h > 0 || sy !== null);
      reveal(focused.current);
      // Secondary settle pass for Android OEM keyboards whose suggestion strip animates late
      if (retryTimer.current) clearTimeout(retryTimer.current);
      retryTimer.current = setTimeout(() => {
        retryTimer.current = null;
        if (keyboardHeightRef.current > 0 || keyboardTop.current !== null) {
          reveal(focused.current);
        }
      }, Platform.OS === 'android' ? 140 : 60);
    };

    const handleHide = () => {
      keyboardTop.current = null;
      keyboardHeightRef.current = 0;
      focused.current = null;
      measuredOnce.current = false;
      setKeyboardVisible(false);
      setBottomPadding(0);
      if (retryTimer.current) {
        clearTimeout(retryTimer.current);
        retryTimer.current = null;
      }
      reveal(null);
    };

    const subs =
      Platform.OS === 'ios'
        ? [
            Keyboard.addListener('keyboardWillShow', handleShowOrChange),
            Keyboard.addListener('keyboardWillChangeFrame', handleShowOrChange),
            Keyboard.addListener('keyboardWillHide', handleHide),
          ]
        : [
            Keyboard.addListener('keyboardDidShow', handleShowOrChange),
            Keyboard.addListener('keyboardDidChangeFrame', handleShowOrChange),
            Keyboard.addListener('keyboardDidHide', handleHide),
          ];

    return () => {
      subs.forEach((s) => s?.remove?.());
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      if (retryTimer.current) clearTimeout(retryTimer.current);
    };
  }, [reveal]);

  const focusContextValue = useMemo(
    () => ({ reveal, availableHeight, keyboardVisible }),
    [reveal, availableHeight, keyboardVisible],
  );
  const base = StyleSheet.flatten(contentContainerStyle) || {};
  const basePaddingBottom =
    typeof base.paddingBottom === 'number'
      ? base.paddingBottom
      : typeof base.padding === 'number'
      ? base.padding
      : 0;

  return (
    <FocusContext.Provider value={focusContextValue}>
      <View
        ref={viewport}
        style={{ flex: 1 }}
        onLayout={() => {
          measuredOnce.current = false;
          reveal();
        }}
      >
        <ScrollView
          {...props}
          ref={scroll}
          style={[{ flex: 1 }, style]}
          contentContainerStyle={[
            contentContainerStyle,
            { paddingBottom: basePaddingBottom + bottomPadding },
          ]}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
          automaticallyAdjustKeyboardInsets={false}
          scrollEventThrottle={16}
          onScroll={(event) => {
            offset.current = event.nativeEvent.contentOffset.y;
            onScroll?.(event);
          }}
          onLayout={(event) => {
            onLayout?.(event);
            reveal();
          }}
          onContentSizeChange={(w, h) => {
            onContentSizeChange?.(w, h);
            if (keyboardHeightRef.current > 0 || keyboardTop.current !== null) {
              reveal();
            }
          }}
        >
          {children}
        </ScrollView>
      </View>
    </FocusContext.Provider>
  );
});

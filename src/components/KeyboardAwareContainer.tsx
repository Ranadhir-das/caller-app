import React, { createContext, forwardRef, useCallback, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Keyboard, Platform, ScrollView, ScrollViewProps, StyleSheet, TextInput, View } from 'react-native';

type Measurable = { measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => void };
const FocusContext = createContext({ reveal: (_target?: Measurable | null) => {}, availableHeight: 320 });
export const useKeyboardField = () => useContext(FocusContext);
export interface KeyboardAwareContainerProps extends ScrollViewProps { extraScrollHeight?: number; }
export interface KeyboardAwareContainerRef {
  scrollTo: (options: { x?: number; y?: number; animated?: boolean }) => void;
  scrollToEnd: (options?: { animated?: boolean }) => void;
  getScrollView: () => ScrollView | null;
}

export const KeyboardAwareContainer = forwardRef<KeyboardAwareContainerRef, KeyboardAwareContainerProps>(function KeyboardAwareContainer(
  { children, extraScrollHeight = 12, contentContainerStyle, style, onScroll, onLayout, onContentSizeChange, ...props }, ref
) {
  const scroll = useRef<ScrollView>(null);
  const viewport = useRef<View>(null);
  const focused = useRef<Measurable | null>(null);
  const offset = useRef(0);
  const keyboardTop = useRef<number | null>(null);
  const frame = useRef<number | null>(null);
  const measuredOnce = useRef(false);
  const [overlap, setOverlap] = useState(0);
  const [availableHeight, setAvailableHeight] = useState(320);
  const reveal = useCallback((target?: Measurable | null) => {
    if (target !== undefined) focused.current = target;
    if (keyboardTop.current === null && measuredOnce.current && target === undefined) {
      return;
    }
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      viewport.current?.measureInWindow((_x, y, _w, height) => {
        measuredOnce.current = true;
        const bottom = Math.min(y + height, keyboardTop.current ?? y + height);
        const nextOverlap = Math.max(0, Math.round(y + height - bottom));
        const nextAvailable = Math.max(0, Math.round(bottom - y));
        setOverlap(prev => (Math.abs(prev - nextOverlap) >= 1 ? nextOverlap : prev));
        setAvailableHeight(prev => (Math.abs(prev - nextAvailable) >= 1 ? nextAvailable : prev));
        if (keyboardTop.current === null) return;
        const input = focused.current || TextInput.State.currentlyFocusedInput();
        input?.measureInWindow((_ix: number, iy: number, _iw: number, ih: number) => {
          const delta = iy + ih > bottom - extraScrollHeight
            ? iy + ih - bottom + extraScrollHeight
            : iy < y + extraScrollHeight ? iy - y - extraScrollHeight : 0;
          if (Math.abs(delta) > 1) scroll.current?.scrollTo({ y: Math.max(0, offset.current + delta), animated: true });
        });
      });
    });
  }, [extraScrollHeight]);
  useImperativeHandle(ref, () => ({ scrollTo: options => scroll.current?.scrollTo(options), scrollToEnd: options => scroll.current?.scrollToEnd(options), getScrollView: () => scroll.current }));
  useEffect(() => {
    const show = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillChangeFrame' : 'keyboardDidShow', event => { keyboardTop.current = event.endCoordinates.screenY; reveal(focused.current); });
    const hide = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', () => { keyboardTop.current = null; focused.current = null; setOverlap(0); measuredOnce.current = false; reveal(null); });
    return () => { show.remove(); hide.remove(); if (frame.current !== null) cancelAnimationFrame(frame.current); };
  }, [reveal]);
  const focusContextValue = useMemo(() => ({ reveal, availableHeight }), [reveal, availableHeight]);
  const base = StyleSheet.flatten(contentContainerStyle) || {};
  return <FocusContext.Provider value={focusContextValue}><View ref={viewport} style={{ flex: 1 }} onLayout={() => { measuredOnce.current = false; reveal(); }}>
    <ScrollView {...props} ref={scroll} style={[{ flex: 1 }, style]}
      contentContainerStyle={[contentContainerStyle, { paddingBottom: (typeof base.paddingBottom === 'number' ? base.paddingBottom : typeof base.padding === 'number' ? base.padding : 0) + overlap }]}
      keyboardShouldPersistTaps="handled" keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'} automaticallyAdjustKeyboardInsets={false}
      scrollEventThrottle={16} onScroll={event => { offset.current = event.nativeEvent.contentOffset.y; onScroll?.(event); }}
      onLayout={event => { onLayout?.(event); reveal(); }}
      onContentSizeChange={(w, h) => { onContentSizeChange?.(w, h); if (keyboardTop.current !== null) reveal(); }}>
      {children}
    </ScrollView>
  </View></FocusContext.Provider>;
});

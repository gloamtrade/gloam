import * as Haptics from "expo-haptics";
import { useEffect } from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, {
  Easing,
  FadeOut,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import Svg, { Defs, Ellipse, RadialGradient, Stop } from "react-native-svg";

import { usePalette } from "@/theme";

const N = 9;
const DURATION = 3000;
const TILE = 132;

/** A repeatable scatter, so the intro looks the same every time it plays. */
function scatter(i: number) {
  const a = Math.sin(i * 12.9898) * 43758.5453;
  const b = Math.sin(i * 78.233) * 12543.123;
  return { x: (a - Math.floor(a) - 0.5) * 2, y: (b - Math.floor(b) - 0.5) * 2 };
}

function Dot({
  t,
  i,
  j,
  cell,
  spread,
  ink,
}: {
  t: SharedValue<number>;
  i: number;
  j: number;
  cell: number;
  spread: number;
  ink: string;
}) {
  const c = (N - 1) / 2;
  const gx = (j - c) * cell;
  const gy = (i - c) * cell;
  const s = scatter(i * N + j + 1);
  const d = Math.hypot(i - c, j - c) / Math.hypot(c, c);
  const delay = d * 0.12;
  const style = useAnimatedStyle(() => {
    // 0 to 0.34: fly in from the scatter to the grid
    const fly = Math.min(1, Math.max(0, (t.value - delay * 0.6) / 0.3));
    const e = 1 - Math.pow(1 - fly, 3);
    const x = s.x * spread * (1 - e) + gx * e;
    const y = s.y * spread * (1 - e) + gy * e;
    // 0.34 to 0.52: a ripple runs out from the centre
    const ripple = interpolate(
      t.value,
      [0.34 + d * 0.1, 0.42 + d * 0.1, 0.52 + d * 0.1],
      [1, 1.55, 1],
      "clamp",
    );
    // 0.5 to 0.62: everything pulls into the middle as the tile forms
    const pull = interpolate(t.value, [0.5, 0.62], [1, 0], "clamp");
    const opacity = interpolate(
      t.value,
      [0, 0.12, 0.58, 0.64],
      [0, 1, 1, 0],
      "clamp",
    );
    return {
      opacity,
      transform: [
        { translateX: x * pull },
        { translateY: y * pull },
        { scale: ripple * (0.6 + 0.4 * pull) },
      ],
    };
  });
  const size = cell * 0.42;
  return (
    <Animated.View
      style={[
        {
          position: "absolute",
          left: -size / 2,
          top: -size / 2,
          width: size,
          height: size,
          borderRadius: size,
          backgroundColor: ink,
        },
        style,
      ]}
    />
  );
}

/**
 * First open: dots fly in from everywhere, find their grid, ripple once, then
 * pull together into the Gloam mark. Its window opens, a green glow blooms,
 * and the app is there. About three seconds; a tap skips it.
 */
export function Intro({ onDone }: { onDone: () => void }) {
  const p = usePalette();
  const { width, height } = useWindowDimensions();
  const t = useSharedValue(0);

  useEffect(() => {
    t.set(withTiming(1, { duration: DURATION, easing: Easing.linear }));
    const taps = [
      setTimeout(
        () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Soft),
        DURATION * 0.3,
      ),
      setTimeout(
        () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid),
        DURATION * 0.62,
      ),
      setTimeout(
        () =>
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success),
        DURATION * 0.72,
      ),
      setTimeout(onDone, DURATION),
    ];
    return () => taps.forEach(clearTimeout);
  }, [t, onDone]);

  const tile = useAnimatedStyle(() => ({
    opacity: interpolate(t.value, [0.55, 0.62], [0, 1], "clamp"),
    transform: [
      {
        scale: interpolate(
          t.value,
          [0.55, 0.66, 0.72],
          [0.3, 1.08, 1],
          "clamp",
        ),
      },
    ],
  }));
  const win = useAnimatedStyle(() => ({
    transform: [
      {
        scale: interpolate(t.value, [0.66, 0.74, 0.79], [0, 1.25, 1], "clamp"),
      },
    ],
  }));
  const glow = useAnimatedStyle(() => ({
    opacity: interpolate(t.value, [0.68, 0.82, 0.95], [0, 1, 0.9], "clamp"),
    transform: [
      { scale: interpolate(t.value, [0.68, 1], [0.4, 1.25], "clamp") },
    ],
  }));
  const out = useAnimatedStyle(() => ({
    opacity: interpolate(t.value, [0.9, 1], [1, 0], "clamp"),
  }));

  const cell = Math.min(width, 420) / 13;
  const k = TILE / 140;
  return (
    <Animated.View
      exiting={FadeOut.duration(250)}
      style={[StyleSheet.absoluteFill, { zIndex: 50 }]}
    >
      <Animated.View
        style={[StyleSheet.absoluteFill, { backgroundColor: p.bg }, out]}
      >
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onDone}
          accessibilityLabel="Skip intro"
        >
          <View
            style={{ position: "absolute", left: width / 2, top: height / 2 }}
          >
            <Animated.View
              style={[
                {
                  position: "absolute",
                  left: -width * 0.8,
                  top: -width * 0.8,
                  width: width * 1.6,
                  height: width * 1.6,
                },
                glow,
              ]}
            >
              <Svg width="100%" height="100%">
                <Defs>
                  <RadialGradient
                    id="intro"
                    cx="50%"
                    cy="50%"
                    rx="50%"
                    ry="50%"
                  >
                    <Stop offset="0" stopColor="#3E9A68" stopOpacity={0.45} />
                    <Stop
                      offset="0.45"
                      stopColor="#3E9A68"
                      stopOpacity={0.14}
                    />
                    <Stop offset="1" stopColor="#3E9A68" stopOpacity={0} />
                  </RadialGradient>
                </Defs>
                <Ellipse
                  cx="50%"
                  cy="50%"
                  rx="50%"
                  ry="50%"
                  fill="url(#intro)"
                />
              </Svg>
            </Animated.View>
            {Array.from({ length: N }).map((_, i) =>
              Array.from({ length: N }).map((__, j) => (
                <Dot
                  key={`${i}-${j}`}
                  t={t}
                  i={i}
                  j={j}
                  cell={cell}
                  spread={Math.max(width, height) * 0.7}
                  ink={p.ink}
                />
              )),
            )}
            <Animated.View
              style={[
                {
                  position: "absolute",
                  left: -TILE / 2,
                  top: -TILE / 2,
                  width: TILE,
                  height: TILE,
                  borderRadius: 39.4 * k,
                  backgroundColor: p.ink,
                },
                tile,
              ]}
            >
              <Animated.View
                style={[
                  {
                    position: "absolute",
                    left: 65.6 * k,
                    top: 17.5 * k,
                    width: 52.5 * k,
                    height: 52.5 * k,
                    borderRadius: 15.3 * k,
                    backgroundColor: p.bg,
                  },
                  win,
                ]}
              />
            </Animated.View>
          </View>
        </Pressable>
      </Animated.View>
    </Animated.View>
  );
}

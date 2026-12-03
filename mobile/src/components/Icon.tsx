import Svg, { Circle, Path, Rect } from 'react-native-svg';

export type IconName =
  | 'up'
  | 'down'
  | 'plus'
  | 'close'
  | 'back'
  | 'eye'
  | 'eyeOff'
  | 'copy'
  | 'share'
  | 'scan'
  | 'link'
  | 'check'
  | 'bank'
  | 'wallet'
  | 'exchange'
  | 'chevron'
  | 'delete'
  | 'seal'
  | 'key'
  | 'mail'
  | 'words'
  | 'phone'
  | 'bell'
  | 'search'
  | 'lock'
  | 'globe'
  | 'help'
  | 'doc'
  | 'clock'
  | 'sun'
  | 'moon'
  | 'contrast'
  | 'person'
  | 'home'
  | 'gear';

/** A small line icon set drawn for Gloam: 24 grid, 1.75 stroke, round ends. */
export function Icon({ name, size = 22, color }: { name: IconName; size?: number; color: string }) {
  const s = { stroke: color, strokeWidth: 1.75, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, fill: 'none' };
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      {name === 'up' && <Path d="M7 17 17 7M9 7h8v8" {...s} />}
      {name === 'down' && <Path d="M17 7 7 17M15 17H7V9" {...s} />}
      {name === 'plus' && <Path d="M12 5v14M5 12h14" {...s} />}
      {name === 'close' && <Path d="M6 6l12 12M18 6 6 18" {...s} />}
      {name === 'back' && <Path d="M15 5l-7 7 7 7" {...s} />}
      {name === 'chevron' && <Path d="M9 5l7 7-7 7" {...s} />}
      {name === 'check' && <Path d="M5 12.5l4.5 4.5L19 7.5" {...s} />}
      {name === 'home' && (
        <>
          <Path d="M3.5 10.2a1.5 1.5 0 0 1 .55-1.16l7-5.8a1.5 1.5 0 0 1 1.9 0l7 5.8a1.5 1.5 0 0 1 .55 1.16V19a1.5 1.5 0 0 1-1.5 1.5h-14A1.5 1.5 0 0 1 3.5 19Z" {...s} />
          <Path d="M9.5 20.5v-6a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v6" {...s} />
        </>
      )}
      {name === 'gear' && (
        <>
          <Path d="M12.22 2.5h-.44a1.8 1.8 0 0 0-1.8 1.8v.16a1.8 1.8 0 0 1-.9 1.56l-.39.22a1.8 1.8 0 0 1-1.8 0l-.13-.07a1.8 1.8 0 0 0-2.46.66l-.22.38a1.8 1.8 0 0 0 .66 2.46l.13.09a1.8 1.8 0 0 1 .9 1.55v.46a1.8 1.8 0 0 1-.9 1.57l-.13.08a1.8 1.8 0 0 0-.66 2.46l.22.38a1.8 1.8 0 0 0 2.46.66l.13-.07a1.8 1.8 0 0 1 1.8 0l.39.22a1.8 1.8 0 0 1 .9 1.56v.16a1.8 1.8 0 0 0 1.8 1.8h.44a1.8 1.8 0 0 0 1.8-1.8v-.16a1.8 1.8 0 0 1 .9-1.56l.39-.22a1.8 1.8 0 0 1 1.8 0l.13.07a1.8 1.8 0 0 0 2.46-.66l.22-.39a1.8 1.8 0 0 0-.66-2.46l-.13-.07a1.8 1.8 0 0 1-.9-1.57v-.45a1.8 1.8 0 0 1 .9-1.57l.13-.08a1.8 1.8 0 0 0 .66-2.46l-.22-.38a1.8 1.8 0 0 0-2.46-.66l-.13.07a1.8 1.8 0 0 1-1.8 0l-.39-.22a1.8 1.8 0 0 1-.9-1.56V4.3a1.8 1.8 0 0 0-1.8-1.8Z" {...s} />
          <Circle cx="12" cy="12" r="3" {...s} />
        </>
      )}
      {name === 'person' && (
        <>
          <Circle cx="12" cy="8.5" r="3.5" {...s} />
          <Path d="M5 19.5c1.2-3.3 3.9-5 7-5s5.8 1.7 7 5" {...s} />
        </>
      )}
      {name === 'eye' && (
        <>
          <Path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" {...s} />
          <Circle cx="12" cy="12" r="3" {...s} />
        </>
      )}
      {name === 'eyeOff' && (
        <>
          <Path d="M4 4l16 16M10.6 6.1A9 9 0 0 1 12 6c6 0 9.5 6 9.5 6a16 16 0 0 1-2.6 3.3M6.6 7.6C4 9.3 2.5 12 2.5 12S6 18 12 18c1.6 0 3-.4 4.2-1" {...s} />
        </>
      )}
      {name === 'copy' && (
        <>
          <Rect x="8.5" y="8.5" width="11" height="11" rx="3" {...s} />
          <Path d="M15.5 8.5V7a2.5 2.5 0 0 0-2.5-2.5H7A2.5 2.5 0 0 0 4.5 7v6A2.5 2.5 0 0 0 7 15.5h1.5" {...s} />
        </>
      )}
      {name === 'share' && <Path d="M12 15V4M8 8l4-4 4 4M5 12v5.5A2.5 2.5 0 0 0 7.5 20h9a2.5 2.5 0 0 0 2.5-2.5V12" {...s} />}
      {name === 'scan' && <Path d="M4 9V6.5A2.5 2.5 0 0 1 6.5 4H9M15 4h2.5A2.5 2.5 0 0 1 20 6.5V9M20 15v2.5a2.5 2.5 0 0 1-2.5 2.5H15M9 20H6.5A2.5 2.5 0 0 1 4 17.5V15M4 12h16" {...s} />}
      {name === 'link' && <Path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" {...s} />}
      {name === 'bank' && <Path d="M4 9.5 12 5l8 4.5M5.5 10v7M10 10v7M14 10v7M18.5 10v7M4 19.5h16" {...s} />}
      {name === 'wallet' && (
        <>
          <Path d="M19 8V6.5A2.5 2.5 0 0 0 16.5 4h-10A2.5 2.5 0 0 0 4 6.5v11A2.5 2.5 0 0 0 6.5 20h12a1.5 1.5 0 0 0 1.5-1.5v-9A1.5 1.5 0 0 0 18.5 8H6.5" {...s} />
          <Circle cx="16" cy="14" r="1" fill={color} />
        </>
      )}
      {name === 'exchange' && <Path d="M4 8h13l-3.5-3.5M20 16H7l3.5 3.5" {...s} />}
      {name === 'delete' && <Path d="M9 6h10.5A1.5 1.5 0 0 1 21 7.5v9a1.5 1.5 0 0 1-1.5 1.5H9l-6-6 6-6ZM12 9.5l5 5M17 9.5l-5 5" {...s} />}
      {name === 'key' && (
        <>
          <Circle cx="8" cy="15" r="4" {...s} />
          <Path d="M11 12l8-8M16 7l2.5 2.5M14 9l2 2" {...s} />
        </>
      )}
      {name === 'mail' && (
        <>
          <Rect x="3.5" y="5.5" width="17" height="13" rx="3" {...s} />
          <Path d="M4.5 7.5l7.5 5.5 7.5-5.5" {...s} />
        </>
      )}
      {name === 'words' && <Path d="M5 7h14M5 12h14M5 17h9" {...s} />}
      {name === 'phone' && (
        <>
          <Rect x="6.5" y="2.5" width="11" height="19" rx="3" {...s} />
          <Path d="M10.5 18.5h3" {...s} />
        </>
      )}
      {name === 'bell' && <Path d="M6 16v-5a6 6 0 1 1 12 0v5l1.5 2h-15L6 16ZM10 20.5a2 2 0 0 0 4 0" {...s} />}
      {name === 'search' && (
        <>
          <Circle cx="11" cy="11" r="6.5" {...s} />
          <Path d="M20 20l-4.2-4.2" {...s} />
        </>
      )}
      {name === 'lock' && (
        <>
          <Rect x="5" y="10.5" width="14" height="10" rx="2.5" {...s} />
          <Path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" {...s} />
        </>
      )}
      {name === 'globe' && (
        <>
          <Circle cx="12" cy="12" r="8.5" {...s} />
          <Path d="M3.5 12h17M12 3.5c2.4 2.4 3.5 5.2 3.5 8.5s-1.1 6.1-3.5 8.5c-2.4-2.4-3.5-5.2-3.5-8.5s1.1-6.1 3.5-8.5Z" {...s} />
        </>
      )}
      {name === 'help' && (
        <>
          <Circle cx="12" cy="12" r="8.5" {...s} />
          <Path d="M9.6 9.4a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.2-2.4 3.7" {...s} />
          <Circle cx="12" cy="16.8" r="0.9" fill={color} />
        </>
      )}
      {name === 'doc' && <Path d="M7 3.5h6.5L18 8v11a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 19V5a1.5 1.5 0 0 1 1-1.5ZM13 3.5V8h5M9 12.5h6M9 16h6" {...s} />}
      {name === 'clock' && (
        <>
          <Circle cx="12" cy="12" r="8.5" {...s} />
          <Path d="M12 7.5V12l3 2" {...s} />
        </>
      )}
      {name === 'sun' && (
        <>
          <Circle cx="12" cy="12" r="3.8" {...s} />
          <Path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4" {...s} />
        </>
      )}
      {name === 'moon' && <Path d="M19.5 14.6A7.8 7.8 0 0 1 9.4 4.5a7.8 7.8 0 1 0 10.1 10.1Z" {...s} />}
      {name === 'contrast' && (
        <>
          <Circle cx="12" cy="12" r="8" {...s} />
          <Path d="M12 4a8 8 0 0 1 0 16Z" fill={color} />
        </>
      )}
      {name === 'seal' && (
        <>
          <Circle cx="12" cy="12" r="8" {...s} />
          <Circle cx="12" cy="12" r="3.2" fill={color} />
        </>
      )}
    </Svg>
  );
}

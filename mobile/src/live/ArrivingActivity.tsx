import { HStack, Image, ProgressView, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import { font, foregroundStyle, padding } from '@expo/ui/swift-ui/modifiers';
import { createLiveActivity, type LiveActivityEnvironment } from 'expo-widgets';

/**
 * Money on its way in, on the Lock Screen and in the Dynamic Island. It never
 * shows an amount or who sent it: only that something is arriving, where it
 * is in the trip, and roughly how long is left.
 */
export type ArrivingProps = {
  title: string;
  detail: string;
  progress: number;
  eta: string;
};

const Arriving = (props: ArrivingProps, env: LiveActivityEnvironment) => {
  'widget';
  const green = env.isLuminanceReduced ? '#FFFFFF' : '#4FA174';
  const soft = '#A3A7AE';
  return {
    banner: (
      <VStack spacing={10} modifiers={[padding({ all: 16 })]}>
        <HStack spacing={12}>
          <Image systemName="lock.shield.fill" color={green} size={24} />
          <VStack spacing={2}>
            <Text modifiers={[font({ weight: 'semibold', size: 16 })]}>{props.title}</Text>
            <Text modifiers={[font({ size: 13 }), foregroundStyle(soft)]}>{props.detail}</Text>
          </VStack>
          <Spacer />
          <Text modifiers={[font({ weight: 'semibold', size: 15 })]}>{props.eta}</Text>
        </HStack>
        <ProgressView value={props.progress} />
      </VStack>
    ),
    compactLeading: <Image systemName="lock.shield.fill" color={green} />,
    compactTrailing: <Text modifiers={[font({ weight: 'semibold', size: 14 })]}>{props.eta}</Text>,
    minimal: <Image systemName="lock.shield.fill" color={green} />,
    expandedLeading: (
      <VStack modifiers={[padding({ leading: 8, top: 8 })]}>
        <Image systemName="lock.shield.fill" color={green} size={28} />
      </VStack>
    ),
    expandedCenter: <Text modifiers={[font({ weight: 'semibold', size: 15 })]}>{props.title}</Text>,
    expandedTrailing: (
      <VStack modifiers={[padding({ trailing: 8, top: 8 })]}>
        <Text modifiers={[font({ weight: 'semibold', size: 15 })]}>{props.eta}</Text>
      </VStack>
    ),
    expandedBottom: (
      <VStack spacing={8} modifiers={[padding({ horizontal: 12, bottom: 10 })]}>
        <Text modifiers={[font({ size: 13 }), foregroundStyle(soft)]}>{props.detail}</Text>
        <ProgressView value={props.progress} />
      </VStack>
    ),
  };
};

export default createLiveActivity('GloamArriving', Arriving);

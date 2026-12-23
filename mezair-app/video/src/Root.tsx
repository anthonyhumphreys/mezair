import { SwarmFilm } from './swarm/Film';
import { fps as swarmFps, frames as swarmFrames } from './swarm/timeline';
import { Brace } from './brace/Film';
import { Once } from './once/Film';
import { length as onceFrames } from './once/score';
import { Blackout } from './blackout/Film';
import { length as blackoutFrames } from './blackout/score';
import { Pulse } from './pulse/Film';
import { cuts, makeScore } from './pulse/score';
import { LastSeat } from './seat/Film';
import { length as seatFrames } from './seat/score';
import { Relay } from './relay/Relay';
import { length as relayFrames } from './relay/score';
import { length } from './drop/overdrive-score';
import { Film, Overdrive } from './drop/Film';
import { frames, fps } from './drop/score';
import { Composition } from 'remotion';
import { MEZAIR_SIZZLE_DURATION, MezairSizzle } from './MezairSizzle';
import { MEZAIR_LOGO_SPLASH_DURATION, MezairLogoSplash } from './LogoSplash';

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="Swarm"
        component={SwarmFilm}
        width={3840}
        height={2160}
        fps={swarmFps}
        durationInFrames={swarmFrames}
      />
      <Composition
        id="SwarmFeed"
        component={SwarmFilm}
        width={1080}
        height={1350}
        fps={swarmFps}
        durationInFrames={swarmFrames}
      />
      <Composition
        id="Brace"
        component={Brace}
        width={3840}
        height={2160}
        fps={60}
        durationInFrames={480}
      />
      <Composition
        id="Once"
        component={Once}
        width={3840}
        height={2160}
        fps={60}
        durationInFrames={onceFrames}
      />
      <Composition
        id="Blackout"
        component={Blackout}
        width={3840}
        height={2160}
        fps={60}
        durationInFrames={blackoutFrames}
      />
      {cuts.map((cut, index) => (
        <Composition
          key={cut.id}
          id={'Pulse' + cut.id}
          component={Pulse}
          defaultProps={{ index }}
          width={3840}
          height={2160}
          fps={60}
          durationInFrames={makeScore(cut).length}
        />
      ))}
      <Composition
        id="LastSeat"
        component={LastSeat}
        width={3840}
        height={2160}
        fps={60}
        durationInFrames={seatFrames}
      />
      <Composition
        id="Relay"
        component={Relay}
        width={3840}
        height={2160}
        fps={60}
        durationInFrames={relayFrames}
      />
      <Composition
        id="Overdrive"
        component={Overdrive}
        width={3840}
        height={2160}
        fps={fps}
        durationInFrames={length}
      />
      <Composition
        id="DropOnApproval"
        component={Film}
        width={3840}
        height={2160}
        fps={fps}
        durationInFrames={frames}
      />
      <Composition
        id="MezairSizzle"
        component={MezairSizzle}
        durationInFrames={MEZAIR_SIZZLE_DURATION}
        fps={30}
        width={1920}
        height={1080}
      />
      <Composition
        id="MezairLogoSplash"
        component={MezairLogoSplash}
        durationInFrames={MEZAIR_LOGO_SPLASH_DURATION}
        fps={30}
        width={1920}
        height={1080}
      />
    </>
  );
};

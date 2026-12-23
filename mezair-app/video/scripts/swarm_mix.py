"""Bass and drum bus for Swarm. Inputs are stereo stems from brace-score.py."""

import numpy as np
from scipy import signal

TAU = 2*np.pi


def mix_swarm(rate, drums, air, low, strings, room, gate):
    time = np.arange(len(drums))/rate
    rng = np.random.default_rng(332)
    duck = np.ones_like(time)
    beat = np.zeros_like(time)
    bass = np.zeros_like(time)
    teeth = np.zeros_like(drums)

    def filt(x, hz, mode):
        return signal.sosfilt(signal.butter(2, hz, btype=mode, fs=rate, output='sos'), x, axis=0)

    def window(at, duration):
        start = round(rate*at)
        count = round(rate*duration)
        return slice(start, start+count), np.arange(count)/rate

    # Leave space between the click, the descending kick and the bass answer.
    for at in (0, .4, .8, 1.6, 2, 2.4, 2.8, 3.2, 3.6, 4, 4.4, 5.6, 6):
        i,t = window(at, .35)
        level = .72 if at in (.4, 5.6) else 1.18 if at in (0, 1.6, 3.2, 6) else 1.
        phase = TAU*(47*t + 3.7*(1-np.exp(-42*t)) + .88*(1-np.exp(-330*t)))
        attack = filt(rng.normal(size=len(t)), [1300,8500], 'bandpass')
        body = np.tanh(1.88*np.sin(phase))*np.exp(-3.2*t-51*t*t)
        beat[i] += level*(body+.26*attack*np.exp(-285*t))
        duck[i] = 1-.98*np.exp(-(t/.098)**2)

    # Keep sub phase continuous across the offbeat chops. The octave and fifth
    # live on their own bus so widening the growl never cancels the sub in mono.
    notes = [(0,30,.74),(.8,30,.47),(1.6,30,.8),(2.4,26,.8),
             (3.2,35,.8),(4.,28,.8),(5.6,37,.32),(6.,30,1.94)]
    for at,key,dur in notes:
        i,t = window(at,dur)
        hz = 440*2**((key-69)/12)
        pitch = TAU*hz*(t+.004*(1-np.exp(-56*t)))
        pulse = t % .4
        env = np.minimum(1,t/.008)*np.minimum(1,(dur-t)/.027)
        if at == 6:
            env *= np.exp(-2.35*t)
        else:
            env *= np.interp(pulse,[0,.115,.193,.215,.29,.306,.38,.4],[1,1,.51,1,.91,.36,1,1])
        bass[i] += env*(np.sin(pitch)+.27*np.sin(2*pitch)+.18*np.sin(3*pitch))
        depth = .85+3.1*np.exp(-12*(t%.2))+.6*np.sin(TAU*5*t)
        for ch,side in enumerate((-1,1)):
            phase = pitch+side*.066*np.sin(14*t)
            mid = np.sin(3*phase+depth*np.sin(phase))+.56*np.sin(4*phase+.48)
            grit = np.tanh(mid*3.25)
            teeth[i,ch] += env*(.65+.35*np.cos(TAU*5*t))*grit
    # Compress the string reverb under the kick. A sixteenth of near silence
    # sets up the handoff downbeat without losing the phone break.
    pre = np.interp(time, [3.075,3.103,3.196,3.2],[1,.045,.045,1])
    lead = filt(strings+.82*room,185,'highpass')*gate[:,None]
    kit = filt(drums,125,'highpass')
    top = filt(teeth,[135,3300],'bandpass')
    texture = .61*top+.29*filt(low,100,'highpass')
    musical = (.72*lead*(.53+.47*duck[:,None]) + texture*duck[:,None])
    mix = .77*air + .77*kit + musical + (1.14*beat+.89*bass*duck)[:,None]
    mix *= pre[:,None]
    # Smooth the peaks above the knee with oversampling before PCM quantisation.
    up = signal.resample_poly(filt(mix, 26, 'highpass'), 2, 1, axis=0)
    return signal.resample_poly(np.tanh(1.12*up), 1, 2, axis=0)

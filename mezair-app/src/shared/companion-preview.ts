export type PreviewPoint = { x: number; y: number };
export type PreviewInput =
  | ({ kind: 'tap' } & PreviewPoint)
  | ({ kind: 'swipe'; end: PreviewPoint } & PreviewPoint)
  | { kind: 'text'; text: string }
  | { kind: 'enter' | 'backspace' | 'reload' };
export type PreviewFrame = {
  mode: 'simulator' | 'web';
  target: string;
  width: number;
  height: number;
  revision: string;
  jpeg: string;
};

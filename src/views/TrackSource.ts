import { describeFitMessage, type FitMessage } from 'places/core';

export function decodedFitSource(data: FitMessage[]): string {
  return '[\n' + data.map(message => JSON.stringify(describeFitMessage(message))).join(',\n') + '\n]';
}

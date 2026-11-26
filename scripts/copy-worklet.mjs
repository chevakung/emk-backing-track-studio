import { copyFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';

const source = 'node_modules/spessasynth_lib/dist/spessasynth_processor.min.js';
const targetDir = 'public/vendor';
const target = `${targetDir}/spessasynth_processor.min.js`;

try {
  if (existsSync(source)) {
    await mkdir(targetDir, { recursive: true });
    await copyFile(source, target);
    console.log('Copied SpessaSynth AudioWorklet processor.');
  } else {
    console.warn('SpessaSynth worklet file not found. Check installed package version.');
  }
} catch (error) {
  console.warn('Could not copy SpessaSynth worklet:', error);
}

// Runs simulations off the main thread so the page stays responsive.
import { simulate, type Format, type ModelInput } from "./model";
import { settleWins } from "./projection";

export interface SimJob {
  id: number;
  inputs: ModelInput[];
  fmt: Format;
  sims: number;
  seed: number;
}

self.onmessage = (e: MessageEvent<SimJob>) => {
  const { id, inputs, fmt, sims, seed } = e.data;
  const result = settleWins(simulate(inputs, fmt, sims, seed), inputs, fmt);
  (self as unknown as Worker).postMessage({ id, result });
};

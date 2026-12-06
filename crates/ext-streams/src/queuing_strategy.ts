// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

const countStrategies = new WeakMap<object, number>();
const byteStrategies = new WeakMap<object, number>();
const countSize = () => 1;
const byteSize = (chunk: any) => chunk.byteLength;
Object.defineProperty(countSize, "name", { value: "size", configurable: true });
Object.defineProperty(byteSize, "name", { value: "size", configurable: true });
function strategyMark(init: any): number {
  const settings = dictionary(init);
  const value = settings.highWaterMark;
  if (value === undefined) throw new TypeError("highWaterMark is required");
  return Number(value);
}
class CountQueuingStrategy {
  constructor(init: { highWaterMark: number }) {
    countStrategies.set(this, strategyMark(init));
  }
  get highWaterMark(): number {
    if (!object(this) || !countStrategies.has(this)) {
      throw new TypeError("Incompatible strategy receiver");
    }
    return countStrategies.get(this)!;
  }
  get size(): (chunk: any) => number {
    if (!object(this) || !countStrategies.has(this)) {
      throw new TypeError("Incompatible strategy receiver");
    }
    return countSize;
  }
}
class ByteLengthQueuingStrategy {
  constructor(init: { highWaterMark: number }) {
    byteStrategies.set(this, strategyMark(init));
  }
  get highWaterMark(): number {
    if (!object(this) || !byteStrategies.has(this)) {
      throw new TypeError("Incompatible strategy receiver");
    }
    return byteStrategies.get(this)!;
  }
  get size(): (chunk: any) => number {
    if (!object(this) || !byteStrategies.has(this)) {
      throw new TypeError("Incompatible strategy receiver");
    }
    return byteSize;
  }
}

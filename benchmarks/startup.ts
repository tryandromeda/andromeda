// Minimal script to track runtime cold startup and empty evaluation.
const value = 1 + 1;
if (value !== 2) throw new Error("unexpected result");

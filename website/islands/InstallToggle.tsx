import { useState } from "preact/hooks";

const platforms = [
  {
    name: "Linux / macOS",
    command: "curl -fsSL https://tryandromeda.dev/install.sh | bash",
  },
  {
    name: "PowerShell",
    command:
      'irm -Uri "https://tryandromeda.dev/install.ps1" | Invoke-Expression',
  },
  {
    name: "Cargo",
    command:
      "cargo install --git https://github.com/tryandromeda/andromeda andromeda",
  },
];

export default function InstallToggle() {
  const [selected, setSelected] = useState(0);
  const [copyStatus, setCopyStatus] = useState("Copy");

  async function copy() {
    try {
      await navigator.clipboard.writeText(platforms[selected].command);
      setCopyStatus("Copied");
    } catch {
      setCopyStatus("Select and copy manually");
    }
  }

  return (
    <div class="install-block">
      <div class="install-tabs" role="group" aria-label="Installation platform">
        {platforms.map((platform, index) => (
          <button
            type="button"
            key={platform.name}
            aria-pressed={selected === index}
            onClick={() => {
              setSelected(index);
              setCopyStatus("Copy");
            }}
          >
            {platform.name}
          </button>
        ))}
        <a href="/docs/installation">Other options ↗</a>
      </div>
      <div class="install-command">
        <span aria-hidden="true" class="muted">$</span>
        <code>{platforms[selected].command}</code>
        <button type="button" onClick={copy} aria-live="polite">
          {copyStatus}
        </button>
      </div>
    </div>
  );
}

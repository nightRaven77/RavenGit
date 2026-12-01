// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { invoke } from "@tauri-apps/api/core";
import GitignoreDialog from "./GitignoreDialog";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const api = vi.mocked(invoke);

describe("GitignoreDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    HTMLDialogElement.prototype.showModal = function () {
      this.setAttribute("open", "");
    };
    HTMLDialogElement.prototype.close = function () {
      this.removeAttribute("open");
    };
  });

  afterEach(cleanup);

  it("permite seleccionar preset por extensión y aplicar la regla a .gitignore", async () => {
    api.mockImplementation(async (cmd, args) => {
      if (cmd === "preview_gitignore_add") {
        const payload = args as { pattern: string; target: string };
        return {
          target: payload.target,
          targetPath: ".gitignore",
          pattern: payload.pattern,
          alreadyPresent: false,
          tracked: false,
          willCreateFile: true,
          previewLines: [`+ ${payload.pattern}`],
        };
      }
      if (cmd === "apply_gitignore_add") {
        return {
          targetPath: ".gitignore",
          pattern: "*.log",
          added: true,
          untrackPerformed: false,
          changes: null,
          message: "Se añadió «*.log» a .gitignore.",
        };
      }
      return null;
    });

    const onApplied = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(
      <GitignoreDialog
        repoId="r1"
        path="logs/app.log"
        onClose={onClose}
        onLock={vi.fn()}
        onApplied={onApplied}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Extensión \(\*\.log\)/ }),
      ).toBeTruthy();
    });

    await userEvent.click(
      screen.getByRole("button", { name: /Extensión \(\*\.log\)/ }),
    );
    await waitFor(() => {
      expect(api).toHaveBeenCalledWith("preview_gitignore_add", {
        id: "r1",
        path: "logs/app.log",
        pattern: "*.log",
        target: "repoGitignore",
      });
    });

    await userEvent.click(screen.getByRole("button", { name: "Añadir regla" }));
    await waitFor(() => {
      expect(api).toHaveBeenCalledWith("apply_gitignore_add", {
        id: "r1",
        path: "logs/app.log",
        pattern: "*.log",
        target: "repoGitignore",
        untrackIfTracked: false,
      });
    });
    expect(onApplied).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("avisa cuando el archivo está rastreado y permite elegir assume-unchanged", async () => {
    api.mockResolvedValue({
      target: "repoGitignore",
      targetPath: ".gitignore",
      pattern: "config.local.json",
      alreadyPresent: false,
      tracked: true,
      willCreateFile: false,
      previewLines: ["+ config.local.json"],
    });
    const onUseAssumeUnchanged = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    render(
      <GitignoreDialog
        repoId="r1"
        path="config.local.json"
        onClose={onClose}
        onLock={vi.fn()}
        onApplied={vi.fn()}
        onUseAssumeUnchanged={onUseAssumeUnchanged}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByText(/Archivo actualmente rastreado por Git/),
      ).toBeTruthy();
    });

    await userEvent.click(
      screen.getByRole("button", {
        name: /Ignorar localmente con --assume-unchanged/,
      }),
    );
    expect(onUseAssumeUnchanged).toHaveBeenCalledWith("config.local.json");
    expect(onClose).toHaveBeenCalledOnce();
  });
});

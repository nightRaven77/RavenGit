// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { invoke } from "@tauri-apps/api/core";
import MovePathDialog from "./MovePathDialog";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const api = vi.mocked(invoke);

describe("MovePathDialog", () => {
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

  it("previsualiza y mueve una carpeta usando git mv", async () => {
    api.mockImplementation(async (cmd) => {
      if (cmd === "preview_move_repo_path") {
        return {
          source: "src/old",
          destination: "src/moved",
          isDir: true,
          tracked: true,
          willCreateParents: false,
          affectedCount: 3,
        };
      }
      if (cmd === "move_repo_path") {
        return {
          source: "src/old",
          destination: "src/moved",
          usedGitMv: true,
          changes: null,
          message: "carpeta movido de «src/old» a «src/moved» (git mv).",
        };
      }
      return null;
    });

    const onMoved = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(
      <MovePathDialog
        repoId="r1"
        initialSource="src/old"
        onClose={onClose}
        onLock={vi.fn()}
        onMoved={onMoved}
      />,
    );

    const dstInput = screen.getByLabelText("Nueva ubicación o nombre");
    await userEvent.clear(dstInput);
    await userEvent.type(dstInput, "src/moved");

    await waitFor(() => {
      expect(screen.getByText(/mediante git mv/)).toBeTruthy();
    });

    await userEvent.click(
      screen.getByRole("button", { name: "Mover ubicación" }),
    );
    await waitFor(() => {
      expect(api).toHaveBeenCalledWith("move_repo_path", {
        id: "r1",
        source: "src/old",
        destination: "src/moved",
      });
    });
    expect(onMoved).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });
});

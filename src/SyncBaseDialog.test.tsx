// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { invoke } from "@tauri-apps/api/core";
import SyncBaseDialog from "./SyncBaseDialog";
import type { SyncBaseOptions, SyncBasePreview } from "./types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const api = vi.mocked(invoke);

const baseOptions: SyncBaseOptions = {
  token: "opts-token",
  trusted: true,
  currentBranch: "feature/pr",
  branches: ["main", "feature/pr"],
  defaultBaseBranch: "main",
  remotes: [{ name: "origin", url: "https://example.invalid/repo.git" }],
  defaultRemote: "origin",
  restriction: null,
  integrationRestriction: null,
  pendingChanges: 0,
};

const basePreview: SyncBasePreview = {
  token: "preview-token",
  remote: "origin",
  url: "https://example.invalid/repo.git",
  baseBranch: "main",
  currentBranch: "feature/pr",
  sameBranch: false,
  localBaseHash: "a".repeat(40),
  remoteBaseHash: "b".repeat(40),
  baseRelation: "fastForward",
  baseIncoming: 1,
  baseLocal: 0,
  canSyncBase: true,
  merge: {
    token: "merge-token",
    source: "refs/heads/main",
    destination: "feature/pr",
    sourceHash: "b".repeat(40),
    destinationHash: "c".repeat(40),
    relation: "diverged",
    incoming: 1,
    local: 1,
    commits: [{ hash: "b".repeat(40), subject: "feat: merged pr" }],
    truncated: false,
    shallow: false,
  },
  canConfirm: true,
  fetchedAt: 1700000000,
};

beforeEach(() => {
  api.mockReset();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

afterEach(cleanup);

it("consulta rama base y confirma actualización + merge sin cambiar de rama", async () => {
  api.mockImplementation(async (command) => {
    if (command === "read_sync_base_options")
      return structuredClone(baseOptions);
    if (command === "preview_sync_base") return structuredClone(basePreview);
    if (command === "confirm_sync_base")
      return {
        message: "Rama main actualizada e integrada en feature/pr.",
        warning: null,
        baseUpdated: true,
        merged: true,
        mergePending: false,
      };
    throw new Error(`Unexpected command: ${command}`);
  });

  const onUpdated = vi.fn(async () => true);
  render(
    <SyncBaseDialog
      repoId="repo-1"
      onClose={vi.fn()}
      onLock={vi.fn()}
      onUpdated={onUpdated}
    />,
  );

  await screen.findByText("feature/pr", { selector: "strong" });
  expect(
    (
      screen.getByRole("combobox", {
        name: "Remoto de origen",
      }) as HTMLSelectElement
    ).value,
  ).toBe("origin");
  expect(
    (
      screen.getByRole("combobox", {
        name: "Rama base local",
      }) as HTMLSelectElement
    ).value,
  ).toBe("main");

  await userEvent.click(
    screen.getByRole("button", { name: "Consultar y revisar" }),
  );
  expect(api).toHaveBeenCalledWith("preview_sync_base", {
    id: "repo-1",
    token: "opts-token",
    remote: "origin",
    baseBranch: "main",
  });
  await screen.findByText(/feat: merged pr/);

  await userEvent.click(
    screen.getByRole("button", {
      name: "Actualizar main e integrar en feature/pr",
    }),
  );
  await waitFor(() => expect(onUpdated).toHaveBeenCalledOnce());
  expect(api).toHaveBeenCalledWith("confirm_sync_base", {
    id: "repo-1",
    previewToken: "preview-token",
  });
  await screen.findByText("Rama main actualizada e integrada en feature/pr.");
});

it("bloquea confirmación si la rama base local divergió del remoto", async () => {
  api.mockImplementation(async (command) => {
    if (command === "read_sync_base_options")
      return structuredClone(baseOptions);
    if (command === "preview_sync_base")
      return {
        ...structuredClone(basePreview),
        baseRelation: "diverged",
        baseLocal: 2,
        baseIncoming: 1,
        canSyncBase: false,
        canConfirm: false,
      };
    throw new Error(`Unexpected command: ${command}`);
  });

  render(
    <SyncBaseDialog
      repoId="repo-1"
      onClose={vi.fn()}
      onLock={vi.fn()}
      onUpdated={vi.fn(async () => true)}
    />,
  );

  await userEvent.click(
    await screen.findByRole("button", { name: "Consultar y revisar" }),
  );
  await screen.findByText(/No se fuerza fast-forward/);
  const confirm = screen.getByRole("button", {
    name: "Integrar main en feature/pr",
  }) as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
});

it("permite consultar con cambios pendientes pero bloquea confirmar y enlaza a Cambios y Stash", async () => {
  api.mockImplementation(async (command) => {
    if (command === "read_sync_base_options")
      return {
        ...structuredClone(baseOptions),
        pendingChanges: 2,
        integrationRestriction:
          "Guarda tus cambios en un commit o usa Stash antes de sincronizar la rama base.",
      };
    if (command === "preview_sync_base") return structuredClone(basePreview);
    throw new Error(`Unexpected command: ${command}`);
  });

  const onGoChanges = vi.fn();
  const onOpenStash = vi.fn();
  render(
    <SyncBaseDialog
      repoId="repo-1"
      onClose={vi.fn()}
      onLock={vi.fn()}
      onUpdated={vi.fn(async () => true)}
      onGoChanges={onGoChanges}
      onOpenStash={onOpenStash}
    />,
  );

  await screen.findByText(
    "Guarda tus cambios en un commit o usa Stash antes de sincronizar la rama base.",
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Consultar y revisar" }),
  );
  await screen.findByText(/feat: merged pr/);

  const confirm = screen.getByRole("button", {
    name: "Actualizar main e integrar en feature/pr",
  }) as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);

  await userEvent.click(screen.getByRole("button", { name: "Ir a Cambios" }));
  expect(onGoChanges).toHaveBeenCalledOnce();
});

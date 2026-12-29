// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { invoke } from "@tauri-apps/api/core";
import PullPanel from "./PullPanel";
import type { PullOptions, PullPreview } from "./types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const api = vi.mocked(invoke);
const options: PullOptions = {
  token: "options",
  trusted: true,
  branch: "main",
  remote: "equipo",
  remoteBranch: "main",
  url: "https://example.invalid/equipo.git",
  restriction: null,
};
const preview: PullPreview = {
  token: "review",
  remote: "equipo",
  remoteBranch: "main",
  url: options.url!,
  fetchedAt: 1792590000,
  merge: {
    token: "merge",
    source: "refs/remotes/equipo/main",
    destination: "main",
    sourceHash: "b".repeat(40),
    destinationHash: "a".repeat(40),
    relation: "fastForward",
    incoming: 1,
    local: 0,
    commits: [{ hash: "b".repeat(40), subject: "Cambio remoto revisado" }],
    truncated: false,
    shallow: false,
  },
};
function mount(
  active = true,
  updated = true,
  extra?: { onChanges?: () => void; onStash?: () => void },
) {
  const handlers = {
    onLock: vi.fn(),
    onUpdated: vi.fn(async () => updated),
    onBranches: vi.fn(),
    ...extra,
  };
  render(<PullPanel active={active} repoId="fixture" {...handlers} />);
  return handlers;
}
afterEach(cleanup);
beforeEach(() => {
  api.mockReset();
  api.mockImplementation(async (command) => {
    if (command === "read_pull_options") return structuredClone(options);
    if (command === "preview_pull") return structuredClone(preview);
    if (command === "integrate_pull")
      return { message: "Fast-forward completado.", warning: null };
    throw new Error(`Unexpected command: ${command}`);
  });
});

it("abrir Pull sólo lee configuración y no hace Fetch ni merge", async () => {
  mount();
  await screen.findByText("equipo");
  expect(api.mock.calls.map(([command]) => command)).toEqual([
    "read_pull_options",
  ]);
  expect(
    screen.queryByRole("button", { name: "Confirmar integración con merge" }),
  ).toBeNull();
});
it("la vista inactiva no lee ni contacta al servidor", () => {
  mount(false);
  expect(api).not.toHaveBeenCalled();
});
it("separa la confirmación de Fetch de la integración del hash revisado", async () => {
  const handlers = mount();
  await userEvent.click(
    await screen.findByRole("button", {
      name: "Confirmar Fetch y revisar Pull",
    }),
  );
  await screen.findByText(/Cambio remoto revisado/);
  await waitFor(() => expect(handlers.onLock).toHaveBeenLastCalledWith(false));
  expect(api).toHaveBeenCalledWith("preview_pull", {
    id: "fixture",
    token: options.token,
  });
  expect(api.mock.calls.some(([command]) => command === "integrate_pull")).toBe(
    false,
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Confirmar integración con merge" }),
  );
  await screen.findByText("Fast-forward completado.");
  expect(api).toHaveBeenCalledWith("integrate_pull", {
    id: "fixture",
    previewToken: preview.token,
  });
  expect(
    api.mock.calls.filter(([command]) => command === "integrate_pull"),
  ).toHaveLength(1);
});
it("sin upstream bloquea Fetch sin elegir origin ni otro remoto", async () => {
  api.mockResolvedValue({
    ...options,
    remote: null,
    remoteBranch: null,
    restriction: "Configura un único upstream",
  });
  mount();
  await screen.findByText("Configura un único upstream");
  expect(
    (
      screen.getByRole("button", {
        name: "Confirmar Fetch y revisar Pull",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  expect(api.mock.calls.map(([command]) => command)).toEqual([
    "read_pull_options",
  ]);
});
it("la autorización persistente no hace Fetch implícito", async () => {
  let trusted = false;
  api.mockImplementation(async (command) => {
    if (command === "read_pull_options") return { ...options, trusted };
    if (command === "authorize_repository") {
      trusted = true;
      return {};
    }
    throw new Error(`Unexpected command: ${command}`);
  });
  mount();
  await screen.findByText(/Git puede ejecutar filtros y hooks configurados/);
  await userEvent.click(
    await screen.findByRole("button", { name: "Autorizar operaciones" }),
  );
  await screen.findByText("equipo");
  expect(api.mock.calls.some(([command]) => command === "preview_pull")).toBe(
    false,
  );
});
it("un Fetch fallido no ofrece integrar una referencia antigua ni se reintenta", async () => {
  api.mockImplementation(async (command) => {
    if (command === "read_pull_options") return options;
    throw { message: "No existe la rama remota" };
  });
  mount();
  await userEvent.click(
    await screen.findByRole("button", {
      name: "Confirmar Fetch y revisar Pull",
    }),
  );
  expect((await screen.findByRole("alert")).textContent).toContain(
    "No existe la rama remota",
  );
  expect(
    screen.queryByRole("button", { name: "Confirmar integración con merge" }),
  ).toBeNull();
  expect(
    api.mock.calls.filter(([command]) => command === "preview_pull"),
  ).toHaveLength(1);
});
it.each([false, true])(
  "descarta la revisión después de integrar sin reintentar, error: %s",
  async (fails) => {
    api.mockImplementation(async (command) => {
      if (command === "read_pull_options") return options;
      if (command === "preview_pull") return preview;
      if (command === "integrate_pull") {
        if (fails) throw { message: "El upstream cambió" };
        return { message: "Integración confirmada", warning: null };
      }
      throw new Error(`Unexpected command: ${command}`);
    });
    mount(true, false);
    await userEvent.click(
      await screen.findByRole("button", {
        name: "Confirmar Fetch y revisar Pull",
      }),
    );
    await waitFor(() =>
      expect(
        (
          screen.getByRole("button", {
            name: "Confirmar integración con merge",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Confirmar integración con merge" }),
    );
    if (fails)
      expect((await screen.findByRole("alert")).textContent).toContain(
        "El upstream cambió",
      );
    else await screen.findByText(/Integración confirmada.*No repitas/);
    expect(
      screen.queryByRole("button", { name: "Confirmar integración con merge" }),
    ).toBeNull();
    expect(
      api.mock.calls.filter(([command]) => command === "integrate_pull"),
    ).toHaveLength(1);
  },
);
it("actualizar descarta la revisión sin volver a contactar al servidor", async () => {
  const handlers = mount();
  await userEvent.click(
    await screen.findByRole("button", {
      name: "Confirmar Fetch y revisar Pull",
    }),
  );
  await waitFor(() => expect(handlers.onLock).toHaveBeenLastCalledWith(false));
  await userEvent.click(
    screen.getByRole("button", { name: "Actualizar Pull" }),
  );
  expect(
    screen.queryByRole("button", { name: "Confirmar integración con merge" }),
  ).toBeNull();
  expect(
    api.mock.calls.filter(([command]) => command === "preview_pull"),
  ).toHaveLength(1);
  await userEvent.click(
    await screen.findByRole("button", { name: "Gestionar merge en Ramas" }),
  );
  expect(handlers.onBranches).toHaveBeenCalledOnce();
});
it("permite marcar la descarga aditiva de etiquetas nuevas en Pull", async () => {
  mount();
  await userEvent.click(
    await screen.findByRole("checkbox", {
      name: /Descargar también etiquetas remotas nuevas/,
    }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Confirmar Fetch y revisar Pull" }),
  );
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith("preview_pull", {
      id: "fixture",
      token: options.token,
      includeTags: true,
    }),
  );
});

it("con cambios pendientes permite Fetch, muestra atajos y activa Stash guiado con untracked por defecto", async () => {
  const dirtyOptions: PullOptions = {
    ...options,
    restriction: null,
    integrationRestriction:
      "Guarda tus cambios en un commit antes de gestionar ramas.",
    pendingChanges: 3,
    trackedChanges: 2,
    untrackedChanges: 1,
    canStashAndPull: true,
  };
  api.mockImplementation(async (command) => {
    if (command === "read_pull_options") return structuredClone(dirtyOptions);
    if (command === "preview_pull") return structuredClone(preview);
    if (command === "integrate_pull_with_stash")
      return {
        message: "Fast-forward completado. Tus cambios locales se restauraron.",
        warning: null,
        stashHash: "c".repeat(40),
        stashRestored: true,
        stashPreserved: false,
        mergePending: false,
        conflicts: [],
      };
    throw new Error(`Unexpected command: ${command}`);
  });
  const onChanges = vi.fn();
  const onStash = vi.fn();
  mount(true, true, { onChanges, onStash });

  await screen.findByText(/Tienes 3 cambios pendientes/);
  const fetchBtn = screen.getByRole("button", {
    name: "Confirmar Fetch y revisar Pull",
  }) as HTMLButtonElement;
  expect(fetchBtn.disabled).toBe(false);

  await userEvent.click(
    screen.getAllByRole("button", { name: "Ir a Cambios" })[0],
  );
  expect(onChanges).toHaveBeenCalledOnce();
  await userEvent.click(
    screen.getAllByRole("button", { name: "Abrir Stash…" })[0],
  );
  expect(onStash).toHaveBeenCalledOnce();

  await userEvent.click(fetchBtn);
  await screen.findByText(/Integrar con Stash guiado/);

  const directIntegrateBtn = screen.getByRole("button", {
    name: "Confirmar integración con merge",
  }) as HTMLButtonElement;
  expect(directIntegrateBtn.disabled).toBe(true);

  const untrackedCheckbox = screen.getByRole("checkbox", {
    name: "Incluir archivos sin seguimiento",
  }) as HTMLInputElement;
  expect(untrackedCheckbox.checked).toBe(true);

  const guidedBtn = screen.getByRole("button", {
    name: "Guardar en Stash, integrar Pull y restaurar",
  }) as HTMLButtonElement;
  expect(guidedBtn.disabled).toBe(false);

  await userEvent.click(untrackedCheckbox);
  expect(untrackedCheckbox.checked).toBe(false);
  expect(guidedBtn.disabled).toBe(true);
  await screen.findByText(/Hay 1 archivo sin seguimiento/);

  await userEvent.click(untrackedCheckbox);
  expect(guidedBtn.disabled).toBe(false);
  await userEvent.click(guidedBtn);

  await screen.findByText(
    "Fast-forward completado. Tus cambios locales se restauraron.",
  );
  expect(api).toHaveBeenCalledWith("integrate_pull_with_stash", {
    id: "fixture",
    previewToken: preview.token,
    includeUntracked: true,
  });
});

it("muestra advertencia clara y accesos rápidos si el Stash queda preservado tras Pull", async () => {
  const dirtyOptions: PullOptions = {
    ...options,
    integrationRestriction: "Hay cambios pendientes",
    pendingChanges: 1,
    trackedChanges: 1,
    untrackedChanges: 0,
    canStashAndPull: true,
  };
  api.mockImplementation(async (command) => {
    if (command === "read_pull_options") return structuredClone(dirtyOptions);
    if (command === "preview_pull") return structuredClone(preview);
    if (command === "integrate_pull_with_stash")
      return {
        message: "Fast-forward completado.",
        warning:
          "Pull se integró, pero al restaurar tus cambios surgieron conflictos. Tu copia sigue intacta en Stash.",
        stashHash: "d".repeat(40),
        stashRestored: false,
        stashPreserved: true,
        mergePending: false,
        conflicts: ["archivo.txt"],
      };
    throw new Error(`Unexpected command: ${command}`);
  });
  mount(true, true, { onChanges: vi.fn(), onStash: vi.fn() });

  await userEvent.click(
    await screen.findByRole("button", {
      name: "Confirmar Fetch y revisar Pull",
    }),
  );
  await userEvent.click(
    await screen.findByRole("button", {
      name: "Guardar en Stash, integrar Pull y restaurar",
    }),
  );

  await screen.findByText(/Tu copia sigue intacta en Stash/);
  expect(screen.getByRole("button", { name: "Ir a Ramas" })).toBeTruthy();
});

it("actualiza main por fast-forward en Pull y permite integrar main en dev", async () => {
  const devOptions: PullOptions = {
    ...options,
    branch: "dev",
    remoteBranch: "dev",
    baseBranch: "main",
  };
  const devPreview: PullPreview = {
    ...preview,
    remoteBranch: "dev",
    merge: {
      ...preview.merge,
      source: "refs/remotes/equipo/dev",
      destination: "dev",
      relation: "upToDate",
      incoming: 0,
      commits: [],
    },
    baseSync: {
      remote: "equipo",
      baseBranch: "main",
      localBaseHash: "c".repeat(40),
      remoteBaseHash: "c".repeat(40),
      baseUpdated: true,
      baseRelation: "upToDate",
      baseIncoming: 1,
      baseLocal: 0,
      canIntegrate: true,
      merge: {
        token: "base-merge-token",
        source: "refs/heads/main",
        destination: "dev",
        sourceHash: "c".repeat(40),
        destinationHash: "a".repeat(40),
        relation: "fastForward",
        incoming: 1,
        local: 0,
        commits: [{ hash: "c".repeat(40), subject: "Merge PR #42" }],
        truncated: false,
        shallow: false,
      },
    },
  };
  api.mockImplementation(async (command) => {
    if (command === "read_pull_options") return structuredClone(devOptions);
    if (command === "preview_pull") return structuredClone(devPreview);
    if (command === "integrate_pull_base") {
      return { message: "Fast-forward completado.", warning: null };
    }
    throw new Error(`Unexpected command: ${command}`);
  });

  mount();
  await screen.findByText(/Rama base detectada:/);
  await userEvent.click(
    screen.getByRole("button", { name: "Confirmar Fetch y revisar Pull" }),
  );
  await screen.findByText(
    /Tu rama local main se actualizó por fast-forward a cccccccc/,
  );
  await screen.findByText(/Merge PR #42/);

  await userEvent.click(
    screen.getByRole("button", { name: "Integrar main en dev" }),
  );
  await screen.findByText("Fast-forward completado.");
  expect(api).toHaveBeenCalledWith("integrate_pull_base", {
    id: "fixture",
    previewToken: devPreview.token,
  });
});

it("advierte y bloquea integrar rama base cuando main local divergió", async () => {
  const devOptions: PullOptions = {
    ...options,
    branch: "dev",
    remoteBranch: "dev",
    baseBranch: "main",
  };
  const divergedPreview: PullPreview = {
    ...preview,
    remoteBranch: "dev",
    merge: {
      ...preview.merge,
      source: "refs/remotes/equipo/dev",
      destination: "dev",
      relation: "upToDate",
      incoming: 0,
      commits: [],
    },
    baseSync: {
      remote: "equipo",
      baseBranch: "main",
      localBaseHash: "d".repeat(40),
      remoteBaseHash: "c".repeat(40),
      baseUpdated: false,
      baseRelation: "diverged",
      baseIncoming: 1,
      baseLocal: 1,
      canIntegrate: false,
      merge: {
        token: "base-merge-token",
        source: "refs/heads/main",
        destination: "dev",
        sourceHash: "d".repeat(40),
        destinationHash: "a".repeat(40),
        relation: "diverged",
        incoming: 1,
        local: 1,
        commits: [],
        truncated: false,
        shallow: false,
      },
    },
  };
  api.mockImplementation(async (command) => {
    if (command === "read_pull_options") return structuredClone(devOptions);
    if (command === "preview_pull") return structuredClone(divergedPreview);
    throw new Error(`Unexpected command: ${command}`);
  });

  mount();
  await userEvent.click(
    await screen.findByRole("button", {
      name: "Confirmar Fetch y revisar Pull",
    }),
  );
  await screen.findByText(
    /Resuelve la divergencia de main antes de integrarla/,
  );
  expect(
    screen.queryByRole("button", { name: "Integrar main en dev" }),
  ).toBeNull();
});

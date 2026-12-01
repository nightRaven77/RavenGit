// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import StatusBar from "./StatusBar";

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

it("muestra la operación activa y su tiempo incluso en Modo Simple", () => {
  vi.useFakeTimers();
  const startedAt = Date.now();
  const { rerender } = render(
    <StatusBar
      repo={null}
      busy={false}
      loadingMore={false}
      writing={true}
      activeOperation={{
        title: "Fetch en curso",
        detail: "origin/main",
        startedAt,
      }}
      preferencesRepo={null}
      preferenceSave="saved"
      simpleMode={true}
      onToggleSimpleMode={vi.fn()}
      onAuthorizeRepo={vi.fn()}
      onRetrySavePreferences={vi.fn()}
    />,
  );

  expect(screen.getByText("Fetch en curso")).toBeTruthy();
  expect(screen.queryByText(/Modo Simple · Cambiar a Completo/)).toBeNull();

  act(() => {
    vi.advanceTimersByTime(3000);
  });
  expect(screen.getByText("3s")).toBeTruthy();

  rerender(
    <StatusBar
      repo={null}
      busy={false}
      loadingMore={false}
      writing={false}
      activeOperation={null}
      preferencesRepo={null}
      preferenceSave="saved"
      simpleMode={true}
      onToggleSimpleMode={vi.fn()}
      onAuthorizeRepo={vi.fn()}
      onRetrySavePreferences={vi.fn()}
    />,
  );
  expect(screen.getByText("Modo Simple · Cambiar a Completo")).toBeTruthy();
});

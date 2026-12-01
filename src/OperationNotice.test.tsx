// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import OperationNotice, { type OperationResult } from "./OperationNotice";
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});
const result: OperationResult = {
  id: "one",
  status: "confirmed",
  title: "Push completado",
  repository: "Proyecto",
  path: "/fixture/proyecto",
  destination: "main → origin/main",
  message: "Commit verificado en destino.",
};
it("anuncia éxito con contexto, conserva el foco y permite cerrar el aviso", async () => {
  const onClose = vi.fn();
  const button = document.createElement("button");
  document.body.append(button);
  button.focus();
  render(<OperationNotice result={result} onClose={onClose} />);
  expect(screen.getByRole("status").textContent).toContain(
    "Proyecto · main → origin/main",
  );
  expect(document.activeElement).toBe(button);
  await userEvent.click(
    screen.getByRole("button", { name: "Cerrar resultado de operación" }),
  );
  expect(onClose).toHaveBeenCalledOnce();
  button.remove();
});
it("mantiene advertencias como alerta sin presentarlas como fallo de publicación", () => {
  render(
    <OperationNotice
      result={{
        ...result,
        status: "warning",
        warning: "No se pudo actualizar la vista",
      }}
      onClose={vi.fn()}
    />,
  );
  expect(screen.getByRole("alert").textContent).toContain("Push completado");
  expect(screen.getByRole("alert").textContent).toContain(
    "No se pudo actualizar",
  );
});
it("el progreso no puede descartarse mientras la operación sigue pendiente", () => {
  render(
    <OperationNotice
      result={{ ...result, status: "progress", title: "Push en curso" }}
      onClose={vi.fn()}
    />,
  );
  expect(screen.getByRole("status")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});
it("oculta automáticamente avisos confirmados y pausa el temporizador al pasar el cursor o enfocar", () => {
  vi.useFakeTimers();
  const onClose = vi.fn();
  render(
    <OperationNotice result={result} autoHideMs={4000} onClose={onClose} />,
  );

  act(() => {
    vi.advanceTimersByTime(2500);
  });
  expect(onClose).not.toHaveBeenCalled();

  const noticeEl = screen.getByRole("status");
  fireEvent.mouseEnter(noticeEl);
  act(() => {
    vi.advanceTimersByTime(5000);
  });
  expect(onClose).not.toHaveBeenCalled();

  fireEvent.mouseLeave(noticeEl);
  act(() => {
    vi.advanceTimersByTime(1400);
  });
  expect(onClose).not.toHaveBeenCalled();

  act(() => {
    vi.advanceTimersByTime(200);
  });
  expect(onClose).toHaveBeenCalledOnce();
});
it("nunca auto-oculta errores, advertencias ni progreso", () => {
  vi.useFakeTimers();
  const onClose = vi.fn();
  render(
    <>
      <OperationNotice
        result={{ ...result, id: "e1", status: "error", title: "Error" }}
        autoHideMs={4000}
        onClose={onClose}
      />
      <OperationNotice
        result={{ ...result, id: "w1", status: "warning", title: "Aviso" }}
        autoHideMs={4000}
        onClose={onClose}
      />
      <OperationNotice
        result={{ ...result, id: "p1", status: "progress", title: "Progreso" }}
        autoHideMs={4000}
        onClose={onClose}
      />
    </>,
  );

  act(() => {
    vi.advanceTimersByTime(15000);
  });
  expect(onClose).not.toHaveBeenCalled();
});

it("muestra tiempo transcurrido y mensaje orientativo en operaciones largas en progreso", () => {
  vi.useFakeTimers();
  render(
    <OperationNotice
      result={{
        ...result,
        id: "slow-fetch",
        status: "progress",
        title: "Fetch en curso",
      }}
      onClose={vi.fn()}
    />,
  );
  expect(screen.queryByText(/Operación grande o de red en curso/)).toBeNull();

  act(() => {
    vi.advanceTimersByTime(3000);
  });
  expect(screen.getByText("3s")).toBeTruthy();

  act(() => {
    vi.advanceTimersByTime(3000);
  });
  expect(screen.getByText("6s")).toBeTruthy();
  expect(screen.getByText(/Operación grande o de red en curso/)).toBeTruthy();
});

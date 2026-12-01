// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import DialogBanner from "./DialogBanner";

afterEach(cleanup);

it("renderiza variantes semánticas con rol accesible, cierre y acciones", async () => {
  const onDismiss = vi.fn();
  const onAction = vi.fn();
  const scrollIntoView = vi.fn();
  Element.prototype.scrollIntoView = scrollIntoView;

  const { rerender } = render(
    <DialogBanner
      variant="error"
      onDismiss={onDismiss}
      dismissLabel="Cerrar error"
      actions={
        <button type="button" className="button" onClick={onAction}>
          Ir a Cambios
        </button>
      }
    >
      Falta un commit previo
    </DialogBanner>,
  );

  const alert = screen.getByRole("alert");
  expect(alert.className).toContain("banner error");
  expect(alert.textContent).toContain("Falta un commit previo");
  expect(scrollIntoView).toHaveBeenCalled();

  await userEvent.click(screen.getByRole("button", { name: "Ir a Cambios" }));
  expect(onAction).toHaveBeenCalledOnce();
  await userEvent.click(screen.getByRole("button", { name: "Cerrar error" }));
  expect(onDismiss).toHaveBeenCalledOnce();

  rerender(<DialogBanner variant="warning">Advertencia previa</DialogBanner>);
  const status = screen.getByRole("status");
  expect(status.className).toContain("banner warning");

  rerender(<DialogBanner variant="success">Operación confirmada</DialogBanner>);
  expect(screen.getByRole("status").className).toContain("banner success");

  rerender(<DialogBanner variant="notice">Nota informativa</DialogBanner>);
  expect(screen.getByRole("status").className).toContain("banner notice");
});

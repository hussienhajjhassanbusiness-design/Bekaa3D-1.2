import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { QrCode } from "./QrCode";
import { decodeQrSvg } from "@/test/decodeQrSvg";

const URI = "otpauth://totp/Bekaa3D:admin%40example.com?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Bekaa3D";

describe("QrCode", () => {
  it("draws an SVG that decodes back to exactly the given value", () => {
    render(<QrCode value={URI} label="QR code" />);
    const svg = screen.getByRole("img", { name: "QR code" }) as unknown as SVGSVGElement;

    expect(decodeQrSvg(svg)).toBe(URI);
  });

  it("uses no image URL, so nothing is fetched and the value stays in the page", () => {
    const { container } = render(<QrCode value={URI} label="QR code" />);

    expect(container.querySelector("img, image, use")).toBeNull();
    expect(container.innerHTML).not.toContain("JBSWY3DP");
  });
});

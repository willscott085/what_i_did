import { render, screen } from "@testing-library/react";
import { Markdown } from "./Markdown";

const SRC = "https://example.com/pixel.png";

it("shows an image as a link, without loading it", () => {
  const { container } = render(<Markdown>{`![A chart](${SRC})`}</Markdown>);

  expect(container.querySelector("img")).toBeNull();
  expect(screen.getByRole("link", { name: "A chart" })).toHaveAttribute(
    "href",
    SRC,
  );
});

it("does not put a link inside a link for a linked image", () => {
  const { container } = render(
    <Markdown>{`[![A chart](${SRC})](https://example.com/page)`}</Markdown>,
  );

  expect(container.querySelector("img")).toBeNull();
  expect(container.querySelectorAll("a")).toHaveLength(1);
  expect(screen.getByRole("link", { name: "A chart" })).toHaveAttribute(
    "href",
    "https://example.com/page",
  );
});

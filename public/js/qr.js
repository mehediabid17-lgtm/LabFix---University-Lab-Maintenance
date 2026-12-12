import { generateQrMatrix } from '/shared/labfix-logic.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

export function renderQrSvg(svgElement, value, size = 140, label) {
  const matrix = generateQrMatrix(value);
  const gridCount = matrix.length;
  const padding = 2;
  const viewBoxSize = gridCount + padding * 2;
  const accessibleLabel = label ?? `QR code for ${value}`;

  svgElement.setAttribute('width', String(size));
  svgElement.setAttribute('height', String(size));
  svgElement.setAttribute('viewBox', `0 0 ${viewBoxSize} ${viewBoxSize}`);
  svgElement.setAttribute('aria-label', accessibleLabel);
  svgElement.replaceChildren();

  const titleEl = document.createElementNS(SVG_NS, 'title');
  titleEl.textContent = accessibleLabel;
  svgElement.appendChild(titleEl);

  const bgRect = document.createElementNS(SVG_NS, 'rect');
  bgRect.setAttribute('width', String(viewBoxSize));
  bgRect.setAttribute('height', String(viewBoxSize));
  bgRect.setAttribute('class', 'qr-bg');
  svgElement.appendChild(bgRect);

  for (let r = 0; r < gridCount; r++) {
    for (let c = 0; c < gridCount; c++) {
      if (!matrix[r][c]) continue;
      const cell = document.createElementNS(SVG_NS, 'rect');
      cell.setAttribute('x', String(c + padding));
      cell.setAttribute('y', String(r + padding));
      cell.setAttribute('width', '1');
      cell.setAttribute('height', '1');
      cell.setAttribute('class', 'qr-cell');
      svgElement.appendChild(cell);
    }
  }
}

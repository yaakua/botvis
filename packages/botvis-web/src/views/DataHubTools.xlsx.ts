import { boundedZip } from "@t3tools/client-runtime/zip/bounded-zip";
import JSZip from "jszip";
import type { Translate } from "./DataHubTools.logic.ts";

const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const pkg = "http://schemas.openxmlformats.org/package/2006";

function columnName(index: number) {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  }
  return name;
}

export async function writeWorkbook(rows: unknown[][], t: Translate) {
  const zip = new JSZip();
  const link = (type: string, target: string) =>
    `<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${rel}/${type}" Target="${target}"/></Relationships>`;
  zip.file("_rels/.rels", link("officeDocument", "xl/workbook.xml"));
  zip.file("xl/_rels/workbook.xml.rels", link("worksheet", "worksheets/sheet1.xml"));
  zip.file(
    "[Content_Types].xml",
    `<Types xmlns="${pkg}/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
    <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  </Types>`,
  );
  zip.file(
    "xl/workbook.xml",
    `<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  );
  const tooLarge = () =>
    new Error(
      t("Excel size limit exceeded. Export JSON instead.", "超出 Excel 大小限制，请导出 JSON。"),
    );
  if (rows.length > 1048576 || (rows[0]?.length ?? 0) > 16384) throw tooLarge();
  const xml = rows.map((row, index) => {
    const cells = row.map((value, col) => {
      const ref = columnName(col) + (index + 1);
      if (typeof value === "number") return `<c r="${ref}"><v>${value}</v></c>`;
      if (typeof value === "boolean") return `<c r="${ref}" t="b"><v>${Number(value)}</v></c>`;
      const text = String(value);
      if (text.length > 32767) throw tooLarge();
      const escaped = text
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll("\r", "&#13;");
      return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escaped}</t></is></c>`;
    });
    return `<row r="${index + 1}">${cells.join("")}</row>`;
  });
  zip.file(
    "xl/worksheets/sheet1.xml",
    `<worksheet xmlns="${main}"><sheetData>${xml.join("")}</sheetData></worksheet>`,
  );
  return zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" });
}

export async function readWorkbook(bytes: ArrayBuffer, t: Translate) {
  const files = await boundedZip(bytes);
  const invalid = () =>
    new Error(
      t(
        "The first worksheet contains invalid or unsupported data.",
        "首个工作表包含无效或不支持的数据。",
      ),
    );
  function part(path: string) {
    const file = files.get(path);
    if (!file) throw invalid();
    const xml = new TextDecoder().decode(file.bytes);
    if (/<!DOCTYPE/i.test(xml)) throw invalid();
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    if (doc.querySelector("parsererror")) throw invalid();
    return doc;
  }
  const sheet = part("xl/workbook.xml").querySelector("sheet");
  const id = sheet?.getAttributeNS(rel, "id") ?? sheet?.getAttribute("r:id");
  const links = Array.from(part("xl/_rels/workbook.xml.rels").querySelectorAll("Relationship"));
  const target = links.find((link) => link.getAttribute("Id") === id)?.getAttribute("Target");
  if (!target) throw invalid();
  const path = new URL(target, "https://workbook.invalid/xl/").pathname.slice(1);
  const text = (element: Element) =>
    Array.from(element.querySelectorAll("t"), (el) => el.textContent).join("");
  const shared = files.has("xl/sharedStrings.xml")
    ? Array.from(part("xl/sharedStrings.xml").querySelectorAll("si"), text)
    : [];
  const result: string[][] = [];
  for (const row of part(path).querySelectorAll("sheetData > row")) {
    const cells: string[] = [];
    for (const cell of row.querySelectorAll("c")) {
      const ref = cell.getAttribute("r");
      let col = cells.length;
      if (ref) {
        const letters = /^([A-Z]{1,3})\d+$/.exec(ref)?.[1];
        if (!letters) throw invalid();
        col = Array.from(letters).reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
      }
      if (col >= 16384 || col < cells.length) throw invalid();
      const type = cell.getAttribute("t");
      const value = cell.querySelector("v")?.textContent;
      if (type === "e" || (cell.querySelector("f") && value == null)) throw invalid();
      if (type === "s" && (!value || shared[Number(value)] === undefined)) throw invalid();
      if (type === "inlineStr") cells[col] = text(cell);
      else if (type === "s") cells[col] = shared[Number(value)]!;
      else if (type === "b") cells[col] = value === "1" ? "true" : "false";
      else if (value != null) cells[col] = value;
    }
    if (cells.length) result.push(cells);
  }
  return result;
}

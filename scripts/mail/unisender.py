"""Local-only import of a Unisender link report. Never print recipient rows."""
import csv
import json
import re
import sys
from io import StringIO
from pathlib import Path
from urllib.parse import parse_qs, urlsplit


def require(ok):
    if not ok:
        raise ValueError()


def table(path):
    require(path.stat().st_size <= 32 * 1024 * 1024)
    if path.suffix.lower() == ".xlsx":
        # Optional local Excel reader, never loaded for CSV input.
        import openpyxl
        book = openpyxl.load_workbook(path, read_only=True, data_only=True, keep_links=False)
        try:
            require(len(book.worksheets) == 1)
            sheet = book.active
            require((sheet.max_column or 0) <= 128 and (sheet.max_row or 0) <= 200001)
            for row in sheet.iter_rows(values_only=True):
                yield ["" if v is None else str(v) for v in row]
        finally:
            book.close()
        return
    require(path.suffix.lower() in (".csv", ".tsv"))
    raw = path.read_bytes()
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw.decode("cp1251")
    first = text.splitlines()[0]
    delimiter = max((";", ",", "\t"), key=first.count)
    yield from csv.reader(StringIO(text, newline=""), delimiter=delimiter, strict=True)


def aggregate(campaign, rows, single=None):
    require(re.fullmatch(r"ph_20[0-9]{2}(0[1-9]|1[0-2])_[a-z]{2,20}", campaign))
    headers = [re.sub(r"[\s_-]+", "", s.lower()) for s in next(rows)]

    def column(*aliases):
        match = [i for i, label in enumerate(headers) if label in aliases]
        require(len(match) <= 1)
        return match[0] if match else None

    url = column("url", "ссылка", "адресссылки", "link", "ссылкавписьме", "linkurl", "urlссылки", "linkaddress")
    email = column("email", "emailадрес", "адресэлектроннойпочты", "почта", "электроннаяпочта")
    count = column("count", "clicks", "totalclicks", "клики", "всегокликов", "всегопереходов",
                   "переходы", "переходов", "количествопереходов", "количествокликов")
    unique = column("unique", "uniqueclicks", "уникальныепереходы", "уникальныеклики",
                    "уникальныхпереходов", "уникальныхкликов", "перешли", "уникальные")
    event = column("requesttime", "времяперехода", "датаивремяперехода", "датаперехода", "clicktime")
    if url is None:
        require(single == "https://padlhub.ru/sub_hab?utm_source=unisender&utm_medium=email&utm_campaign=" +
                campaign + "&utm_content=ra_boost")
        require(all(i in (email, count, event, unique) for i in range(len(headers))))
    else:
        require(single is None)
    require((email is not None) != (unique is not None))
    require(email is not None or count is not None)
    matched = total = people = 0
    contacts = set()
    for i, row in enumerate(rows):
        require(i < 200000)
        if not any(row):
            continue
        require(len(row) == len(headers))
        if url is not None:
            link = urlsplit(row[url].strip())
            tags = parse_qs(link.query, keep_blank_values=True, max_num_fields=100)
            if "ra_boost" not in tags.get("utm_content", []):
                continue
            require(link.scheme == "https" and link.netloc == "padlhub.ru" and link.path == "/sub_hab")
            for key, v in (("source", "unisender"), ("medium", "email"),
                           ("campaign", campaign), ("content", "ra_boost")):
                require(tags.get("utm_" + key) == [v])
        if event is not None and count is None:
            require(row[event].strip())
        matched += 1
        value = row[count].strip() if count is not None else "1"
        require(re.fullmatch("[0-9]{1,9}", value))
        total += int(value)
        if email is not None:
            address = row[email].strip().casefold()
            require(address and int(value) > 0)
            contacts.add(address)
            people = len(contacts)
        else:
            require(matched == 1 and re.fullmatch("[0-9]{1,9}", row[unique].strip()))
            people = int(row[unique])
    require(matched and people <= total and bool(people) == bool(total))
    if count is None:
        total = None  # A contact list alone does not include repeat clicks.
    return {"campaign": campaign, "visited": {"ra_boost": {"total": total, "unique": people}}}


if __name__ == "__main__":
    try:
        require(len(sys.argv) == 3 or (len(sys.argv) == 5 and sys.argv[3] == "--single-link"))
        print(json.dumps(aggregate(sys.argv[1], table(Path(sys.argv[2])), sys.argv[4] if len(sys.argv) == 5 else None)))
    except Exception:
        sys.exit("Проверьте код кампании, ссылку Рабусты и колонки выгрузки по инструкции.")

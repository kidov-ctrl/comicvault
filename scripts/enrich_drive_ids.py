#!/usr/bin/env python3
r"""
Enriquece um `catalog.json` existente com `driveFileId` de pastas e PDFs usando
APENAS metadados da Google Drive API v3 (`files.list`), sem baixar os arquivos PDF.

Uso:
  pip install google-api-python-client google-auth-oauthlib
  python scripts/enrich_drive_ids.py \
    --catalog "G:\Meu Drive\MARVEL_COPIA\_system\catalog.json" \
    --credentials "credentials.json" \
    --drive-root-name "MARVEL_COPIA"
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
import unicodedata
from pathlib import Path
from typing import Any

FOLDER_MIME = "application/vnd.google-apps.folder"
SHORTCUT_MIME = "application/vnd.google-apps.shortcut"
LOOSE_PUNCT_RE = re.compile(r'[:*?"<>|\\/_–—-]+')
MULTI_SPACE_RE = re.compile(r"\s+")


def normalize_loose_name(name: str) -> str:
    """Normaliza nome removendo acentos, pontuações sanitizadas pelo Windows e espaços extras."""
    nfd = unicodedata.normalize("NFD", name)
    no_accents = "".join(ch for ch in nfd if unicodedata.category(ch) != "Mn")
    cleaned = LOOSE_PUNCT_RE.sub(" ", no_accents)
    return MULTI_SPACE_RE.sub(" ", cleaned).strip().lower()


def is_folder_item(item: dict[str, Any]) -> bool:
    mime = item.get("mimeType")
    if mime == FOLDER_MIME:
        return True
    if mime == SHORTCUT_MIME:
        return item.get("shortcutDetails", {}).get("targetMimeType") == FOLDER_MIME
    return False


def get_target_id(item: dict[str, Any]) -> str:
    if item.get("mimeType") == SHORTCUT_MIME:
        target = item.get("shortcutDetails", {}).get("targetId")
        if target:
            return target
    return item["id"]


def build_drive_service(credentials_path: Path, token_path: Path):
    try:
        from google.auth.transport.requests import Request
        from google.oauth2.credentials import Credentials
        from google_auth_oauthlib.flow import InstalledAppFlow
        from googleapiclient.discovery import build
    except ImportError:
        print(
            "[ERRO] Instale as dependências da Google Drive API:\n"
            "  pip install google-api-python-client google-auth-oauthlib",
            file=sys.stderr,
        )
        raise SystemExit(1)

    scopes = ["https://www.googleapis.com/auth/drive.readonly"]
    creds = None
    if token_path.exists():
        creds = Credentials.from_authorized_user_file(str(token_path), scopes)
    if not creds or not creds.valid:
        if creds and creds.expired and creds.refresh_token:
            creds.refresh(Request())
        else:
            if not credentials_path.exists():
                print(
                    f"[ERRO] Arquivo credentials.json não encontrado em: {credentials_path}",
                    file=sys.stderr,
                )
                raise SystemExit(1)
            flow = InstalledAppFlow.from_client_secrets_file(str(credentials_path), scopes)
            creds = flow.run_local_server(port=0)
        token_path.write_text(creds.to_json(), encoding="utf-8")

    return build("drive", "v3", credentials=creds)


def find_root_folder_id(service: Any, folder_name: str) -> str:
    escaped = folder_name.replace("\\", "\\\\").replace("'", "\\'")
    query = f"name = '{escaped}' and mimeType = '{FOLDER_MIME}' and trashed = false"
    resp = (
        service.files()
        .list(
            q=query,
            fields="files(id, name)",
            pageSize=10,
            supportsAllDrives=True,
            includeItemsFromAllDrives=True,
        )
        .execute()
    )
    files = resp.get("files", [])
    if not files:
        print(f"[ERRO] Pasta '{folder_name}' não encontrada no Google Drive.", file=sys.stderr)
        raise SystemExit(1)
    return files[0]["id"]


def list_children(service: Any, folder_id: str) -> list[dict[str, Any]]:
    children: list[dict[str, Any]] = []
    page_token = None
    query = f"'{folder_id}' in parents and trashed = false"
    while True:
        resp = (
            service.files()
            .list(
                q=query,
                fields="nextPageToken, files(id, name, mimeType, shortcutDetails(targetId, targetMimeType))",
                pageSize=1000,
                supportsAllDrives=True,
                includeItemsFromAllDrives=True,
                pageToken=page_token,
            )
            .execute()
        )
        children.extend(resp.get("files", []))
        page_token = resp.get("nextPageToken")
        if not page_token:
            break
    return children


def strip_pdf_ext(name: str) -> str:
    """Remove extensão .pdf (uma ou mais vezes) para casar arquivos sem extensão no Drive."""
    return re.sub(r"(?:\s*\.pdf)+$", "", name.strip(), flags=re.IGNORECASE)


def pick_best_match(
    children: list[dict[str, Any]],
    target_name: str,
    expect_folder: bool,
) -> dict[str, Any] | None:
    def by_type(items: list[dict[str, Any]]) -> dict[str, Any] | None:
        if not items:
            return None
        for item in items:
            if is_folder_item(item) == expect_folder:
                return item
        return items[0]

    exact = by_type([c for c in children if c.get("name") == target_name])
    if exact:
        return exact

    nfc_target = unicodedata.normalize("NFC", target_name)
    nfc = by_type(
        [c for c in children if unicodedata.normalize("NFC", c.get("name", "")) == nfc_target]
    )
    if nfc:
        return nfc

    loose_target = normalize_loose_name(target_name)
    loose = by_type(
        [c for c in children if normalize_loose_name(c.get("name", "")) == loose_target]
    )
    if loose:
        return loose

    if not expect_folder:
        stem_target = normalize_loose_name(strip_pdf_ext(target_name))
        return by_type(
            [
                c
                for c in children
                if not is_folder_item(c)
                and normalize_loose_name(strip_pdf_ext(c.get("name", ""))) == stem_target
            ]
        )

    return None


def enrich_tree(service: Any, root_node: dict[str, Any], root_folder_id: str) -> dict[str, Any]:
    stats = {
        "folders_matched": 0,
        "folders_missed": 0,
        "files_matched": 0,
        "files_missed": 0,
        "missed_samples": [],
    }

    def walk(node: dict[str, Any], drive_folder_id: str) -> None:
        node["driveFileId"] = drive_folder_id
        stats["folders_matched"] += 1

        try:
            children = list_children(service, drive_folder_id)
        except Exception as exc:
            print(f"[AVISO] Erro ao listar '{node.get('relativePath', '')}': {exc}", file=sys.stderr)
            return

        for f in node.get("files", []):
            match = pick_best_match(children, f["name"], expect_folder=False)
            if match:
                f["driveFileId"] = get_target_id(match)
                stats["files_matched"] += 1
            else:
                stats["files_missed"] += 1
                if len(stats["missed_samples"]) < 15:
                    stats["missed_samples"].append(f.get("relativePath", f["name"]))

        for sub in node.get("folders", []):
            match = pick_best_match(children, sub["name"], expect_folder=True)
            if match:
                walk(sub, get_target_id(match))
            else:
                stats["folders_missed"] += 1
                if len(stats["missed_samples"]) < 15:
                    stats["missed_samples"].append(sub.get("relativePath", sub["name"]))

        total_done = stats["files_matched"] + stats["files_missed"]
        if total_done > 0 and total_done % 500 == 0:
            print(
                f"Progresso: {total_done} arquivos verificados "
                f"(mapeados={stats['files_matched']}, não encontrados={stats['files_missed']})"
            )

    walk(root_node, root_folder_id)
    return stats


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Popula driveFileId em um catalog.json existente via Google Drive API (somente metadados)."
    )
    parser.add_argument("--catalog", required=True, help="Caminho para o catalog.json")
    parser.add_argument("--credentials", default="credentials.json", help="Caminho para credentials.json OAuth Desktop")
    parser.add_argument("--token", default="token_drive.json", help="Arquivo de cache do token OAuth")
    parser.add_argument("--drive-root-id", help="ID da pasta raiz no Drive (ex: MARVEL_COPIA)")
    parser.add_argument("--drive-root-name", default="MARVEL_COPIA", help="Nome da pasta raiz se --drive-root-id não for informado")
    args = parser.parse_args()

    catalog_path = Path(args.catalog).expanduser().resolve()
    if not catalog_path.exists():
        print(f"[ERRO] catalog.json não encontrado: {catalog_path}", file=sys.stderr)
        return 1

    catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
    root_node = catalog.get("root")
    if not isinstance(root_node, dict):
        print("[ERRO] Estrutura 'root' inválida no catalog.json.", file=sys.stderr)
        return 1

    service = build_drive_service(Path(args.credentials), Path(args.token))
    root_id = args.drive_root_id or find_root_folder_id(service, args.drive_root_name)
    print(f"Iniciando mapeamento de driveFileId a partir de {root_id}...")

    start = time.perf_counter()
    stats = enrich_tree(service, root_node, root_id)
    elapsed = time.perf_counter() - start

    tmp_path = catalog_path.with_suffix(".json.tmp")
    with tmp_path.open("w", encoding="utf-8") as f:
        json.dump(catalog, f, ensure_ascii=False, separators=(",", ":"))
    tmp_path.replace(catalog_path)

    print(
        f"\nConcluído em {elapsed:.2f}s!\n"
        f"- Pastas mapeadas: {stats['folders_matched']} (não encontradas: {stats['folders_missed']})\n"
        f"- PDFs mapeados: {stats['files_matched']} (não encontrados: {stats['files_missed']})\n"
        f"- Catálogo atualizado em: {catalog_path}"
    )
    if stats["missed_samples"]:
        print("\nAmostra de itens não encontrados:")
        for item in stats["missed_samples"]:
            print(f"  - {item}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3

import argparse
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("title")
    parser.add_argument(
        "--task",
        action="append",
        nargs=3,
        required=True,
        metavar=("NAME", "STATUS", "LOG"),
    )
    args = parser.parse_args()

    print(f"## {args.title}\n")
    for name, status, log_path in args.task:
        print(f"- **{name}:** `{status}`")
        if status != "failure":
            continue

        log = Path(log_path)
        if not log_path or not log.is_file():
            print("  - O log detalhado não foi gerado.")
            continue

        lines = log.read_text(errors="replace").splitlines()[-60:]
        if lines:
            print("\n  ```text")
            for line in lines:
                safe_line = line.replace("```", "'''")[:1000]
                print(f"  {safe_line}")
            print("  ```")
        else:
            print("  - O log está vazio.")


if __name__ == "__main__":
    main()

import json
from pathlib import Path
import sys


def execute(ticket, destination):
    if ticket != dict(dispatch=True, state="unknown", workspace="cloud", hold="work",
                      run="run-work", step="step", attempt=1, provider="synthetic",
                      account="acct", route="r", revision="v1", maximum="12"):
        raise ValueError("Unexpected disposable workload")
    inputs = (1, 2, 3, 4)
    receipt = dict(workspace=ticket["workspace"], hold=ticket["hold"], run=ticket["run"],
                   account=ticket["account"], receipt="synthetic-work", actual=len(inputs),
                   output=sum(value * value for value in inputs))
    with destination.open("x", encoding="utf-8") as stream:
        json.dump(receipt, stream)


if __name__ == "__main__":
    execute(json.load(sys.stdin), Path(sys.argv[1]))

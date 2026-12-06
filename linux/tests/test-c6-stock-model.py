#!/usr/bin/env python3
"""Exhaustively check the abstract recovery protocol and its mutants."""
from c6_stock_model import MUTATIONS, check

states, transitions, error = check()
if error:
    raise AssertionError(error)
print(f"MODEL PASS: {states} reachable states, {transitions} transitions")
for mutant in MUTATIONS:
    _, _, counterexample = check(mutant)
    if counterexample is None:
        raise AssertionError(f"surviving model mutation: {mutant}")
    invariant, trace = counterexample
    print(f"KILLED {mutant}: {invariant}: {' -> '.join(trace)}")
print(f"MODEL MUTATION: {len(MUTATIONS)}/{len(MUTATIONS)} killed")

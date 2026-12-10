from app.services.game_theory.nashpy_calculator import NashpyCalculator


def test_prisoners_dilemma_pure_equilibrium_is_mutual_defection():
    result = NashpyCalculator().compute_equilibria([[3, 0], [5, 1]])
    assert result["pure_equilibria"] == [{"row": 1, "col": 1}]


def test_coordination_game_has_two_pure_equilibria():
    result = NashpyCalculator().compute_equilibria([[2, 0], [0, 1]])
    assert result["pure_equilibria"] == [{"row": 0, "col": 0}, {"row": 1, "col": 1}]


def test_coordination_game_mixed_equilibria_are_not_zero_sum():
    result = NashpyCalculator().compute_equilibria([[2, 0], [0, 1]])
    # Two pure equilibria plus one mixed: play the first action with probability 1/3.
    assert len(result["equilibria"]) == 3

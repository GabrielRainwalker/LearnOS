"""Public givens for the existing Ponder item; no formulas or verifier data.

Transcribed from the closed-attempt prompt in p_pdf_plan/ponder_test.txt;
the numerical inputs are also documented in mastery-and-evaluation.md.
Keep these separate from the private crystallography oracle and regression answers.
"""


def public_parameters():
    return {"material": "Cu", "structure": "CFC", "a_nm": "0.3615",
            "hkl": [1, 1, 1], "wavelength_nm": "0.1542", "order": 1}

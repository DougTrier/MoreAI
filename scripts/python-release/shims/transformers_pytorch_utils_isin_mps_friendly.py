# More AI compatibility shim for coqui-tts.
def isin_mps_friendly(elements, test_elements):
    import torch
    return torch.isin(elements, test_elements)


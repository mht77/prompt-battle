from dataclasses import dataclass
from decimal import Decimal

DEFAULT_MODEL = "gemini-nano-banana-3"
SIZES = ["1K", "2K", "4K"]
DEFAULT_SIZE = "1K"
# How many images of the daily limit one image of each size uses.
SIZE_WEIGHTS = {"1K": 1, "2K": 1.5, "4K": 2}

ASPECT_RATIOS = [
    "auto", "1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4",
    "9:16", "16:9", "21:9", "1:4", "4:1", "1:8", "8:1",
]
_STANDARD_RATIOS = [r for r in ASPECT_RATIOS if r not in {"1:4", "4:1", "1:8", "8:1"}]


@dataclass(frozen=True)
class ImageModel:
    id: str
    label: str
    prices: dict[str, Decimal]
    aspect_ratios: list[str]

    def price(self, size):
        return self.prices.get(size)


def _model(id, label, *prices, aspect_ratios=ASPECT_RATIOS):
    return ImageModel(id, label, dict(zip(SIZES, map(Decimal, prices))), aspect_ratios)


KNOWN_MODELS = {
    model.id: model
    for model in [
        _model("gemini-nano-banana-3", "Nano Banana 3", "0.0336", "0.0504", "0.113"),
        _model("gemini-nano-banana-2.1", "Nano Banana 2.1", "0.0336", "0.0504", "0.113"),
        _model("gemini-3.1-flash-image", "Nano Banana 2", "0.067", "0.101", "0.151"),
        _model(
            "gemini-3-pro-image", "Nano Banana Pro", "0.134", "0.134", "0.24",
            aspect_ratios=_STANDARD_RATIOS,
        ),
    ]
}


def get_model(model_id):
    return KNOWN_MODELS.get(model_id) or _model(model_id, model_id)

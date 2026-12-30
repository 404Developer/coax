"""Makes the installer's fonts from the app's: python tools/installer-fonts.py

Windows' own drawing, which the installer uses, wants one plain file for each
weight. Needs `npm ci`, and fonttools and brotli from pip. The font is Outfit,
under the SIL Open Font License; see THIRD-PARTY.md.
"""
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

SOURCE = "node_modules/@fontsource-variable/outfit/files/outfit-latin-wght-normal.woff2"

for weight in (400, 600, 700):
    font = instantiateVariableFont(TTFont(SOURCE), {"wght": weight})
    font.flavor = None
    # A family for each weight, so that asking by name always finds the right one,
    # also on a computer that has Outfit installed
    family = f"Outfit Coax {weight}"
    for number, text in {1: family, 2: "Regular", 3: family, 4: family, 6: family.replace(" ", "")}.items():
        font["name"].setName(text, number, 3, 1, 0x409)
    for number in (16, 17, 25):
        font["name"].removeNames(number)
    font["OS/2"].usWeightClass = 400
    font["OS/2"].fsSelection = 0x40
    font["head"].macStyle = 0
    font.save(f"apps/desktop/installer/art/outfit-{weight}.ttf")
    print(family, "capitals", font["OS/2"].sCapHeight, "of", font["head"].unitsPerEm)

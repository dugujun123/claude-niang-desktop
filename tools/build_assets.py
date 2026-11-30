"""把现成的 Claude 娘图整理成桌宠素材（可重跑）。

本体：宠物_v2 的全身三态（idle 待机 / working 看书 / done 举书），三张按同一个外框裁切，
      切换状态时人不会跳位置。外框只按待机、看书两张算，换举书图时外框不变。
      宠物_v2/done.png 在 2026-11-30 换成了 Codex 修好右臂的版本
      （桌宠新增动作_20261129/05_完成举书_右臂修正版.png，整体下移 6 像素让鞋底对齐待机图，再放回原位置），
      Claude 娘宠物插件（niang-pet）的桌面面板也用这张。
新增动作：Codex 出的新帧（坐下打盹三张、伸懒腰、被拎起来、落地屈膝），原图 1060x1484，和待机图同一套构图。
      整张画布等比缩到和待机图一样大，不裁边，留白原样保留，所有本体帧共用一个显示框（统一高度、底部居中）。
      站在地上的帧按鞋底对齐待机图：原图鞋底高了或低了就先上下挪回去再缩（伸懒腰那张原图高了 33 像素）；
      被拎起来那张脚本来就不着地，不挪。
气泡：表情包 Codex 原图 01-16（不带字的半身动作），缩到 192 见方。
托盘：从待机图裁脸，出 22 和 44 像素两张（@2x 给 Retina 屏）。

用法：python3 tools/build_assets.py          全部重新生成
      python3 tools/build_assets.py new      只重新生成 Codex 新出的那几帧
"""
import sys
from pathlib import Path
from PIL import Image

HERE = Path(__file__).resolve().parent.parent
STICKERS = Path.home() / "Documents/trae_projects/Claude/交付物/Claude娘微信表情"
BODY_SRC = STICKERS / "花样测试/宠物_v2"
POSE_SRC = STICKERS / "Codex出图/正式_v2"
DOZE_SRC = Path.home() / "Documents/New project/交付物/Claude娘角色设定/桌宠新增动作_20261129"
# (输出名, 原图名, 站在地上要不要按鞋底对齐)。坐下打盹按播放顺序：idle → sitdown1 → sitdown2 → doze
NEW_FRAMES = [
    ("sitdown1", "06_坐下过渡_屈膝下蹲.png", True),
    ("sitdown2", "07_坐下过渡_即将坐稳.png", True),
    ("doze", "01_待机打盹_修正对齐版.png", True),
    ("stretch", "02_醒来伸懒腰.png", True),
    ("dangle", "03_拖起悬空.png", False),
    ("crouch", "04_落地屈膝_对齐版.png", True),
]
OUT_BODY = HERE / "assets/body"
OUT_POSE = HERE / "assets/poses"
OUT_ICON = HERE / "assets/icon"
PAD = 4


def main():
    for d in (OUT_BODY, OUT_POSE, OUT_ICON):
        d.mkdir(parents=True, exist_ok=True)

    states = ["idle", "working", "done"]
    imgs = {s: Image.open(BODY_SRC / f"{s}.png").convert("RGBA") for s in states}
    boxes = [imgs[s].getbbox() for s in ("idle", "working")]
    x0 = max(min(b[0] for b in boxes) - PAD, 0)
    y0 = max(min(b[1] for b in boxes) - PAD, 0)
    x1 = min(max(b[2] for b in boxes) + PAD, 512)
    y1 = min(max(b[3] for b in boxes) + PAD, 512)
    for s, im in imgs.items():
        im.crop((x0, y0, x1, y1)).save(OUT_BODY / f"{s}.png", optimize=True)
    print(f"body crop {x0},{y0},{x1},{y1} -> {x1 - x0}x{y1 - y0}")

    for i in range(1, 17):
        name = f"{i:02d}.png"
        im = Image.open(POSE_SRC / name).convert("RGBA")
        im = im.crop(im.getbbox())
        im.thumbnail((192, 192), Image.LANCZOS)
        canvas = Image.new("RGBA", (192, 192), (0, 0, 0, 0))
        canvas.alpha_composite(im, ((192 - im.width) // 2, 192 - im.height))
        canvas.save(OUT_POSE / name, optimize=True)
    print("poses 16 done")

    # 托盘图标：脸部居中裁方块
    idle = imgs["idle"]
    bx0, by0, bx1, by1 = idle.getbbox()
    w = bx1 - bx0
    side = int(w * 0.62)
    cx = bx0 + w // 2
    face = idle.crop((cx - side // 2, by0 + int(side * 0.12), cx + side // 2, by0 + int(side * 0.12) + side))
    face.resize((22, 22), Image.LANCZOS).save(OUT_ICON / "tray.png")
    face.resize((44, 44), Image.LANCZOS).save(OUT_ICON / "tray@2x.png")
    face.resize((256, 256), Image.LANCZOS).save(OUT_ICON / "app.png")
    print("icons done")

    build_new()


def sole(im):
    """鞋底在第几行（不透明部分的最下沿）。"""
    return im.getchannel("A").point(lambda v: 255 if v > 40 else 0).getbbox()[3]


def build_new():
    # 和待机图同一张画布尺寸：整张缩放，不按内容裁切，鞋底和留白跟着等比走
    idle = Image.open(OUT_BODY / "idle.png").convert("RGBA")
    ratio = sole(idle) / idle.height
    for name, src, ground in NEW_FRAMES:
        im = Image.open(DOZE_SRC / src).convert("RGBA")
        dy = round(ratio * im.height) - sole(im) if ground else 0
        if dy:
            w, h = im.size
            moved = Image.new("RGBA", im.size, (0, 0, 0, 0))
            moved.paste(im.crop((0, 0, w, h - dy)) if dy > 0 else im.crop((0, -dy, w, h)), (0, max(dy, 0)))
            im = moved
        im.resize(idle.size, Image.LANCZOS).save(OUT_BODY / f"{name}.png", optimize=True)
        print(f"{name}: 鞋底挪 {dy:+d} 像素 -> {idle.size[0]}x{idle.size[1]}")


if __name__ == "__main__":
    if sys.argv[1:] in (["new"], ["doze"]):
        build_new()
    else:
        main()

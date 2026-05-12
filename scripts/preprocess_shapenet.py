import os
import argparse
import numpy as np
from pathlib import Path
import trimesh

def process_mesh(obj_path, out_npz, resolution=64):
    try:
        mesh = trimesh.load(obj_path, force="mesh")
        
        # Center and scale
        bounds = mesh.extents
        max_extent = max(bounds)
        if max_extent == 0:
            return False
            
        mesh.apply_translation(-mesh.center_mass)
        mesh.apply_scale(1.0 / max_extent)
        
        # Voxelize
        voxels = mesh.voxelized(pitch=1.0/resolution)
        occupancy = voxels.matrix.astype(np.float16)
        
        if occupancy.shape != (resolution, resolution, resolution):
            # Pad or crop to exactly resolution^3
            occ = np.zeros((resolution, resolution, resolution), dtype=np.float16)
            s0, s1, s2 = occupancy.shape
            occ[:min(s0, resolution), :min(s1, resolution), :min(s2, resolution)] = \
                occupancy[:min(s0, resolution), :min(s1, resolution), :min(s2, resolution)]
            occupancy = occ
            
        np.savez_compressed(out_npz, occupancy=occupancy)
        return True
    except Exception as e:
        print(f"Failed {obj_path}: {e}")
        return False

def main():
    parser = argparse.ArgumentParser(description="Preprocess ShapeNet and supplementary meshes")
    parser.add_argument("--input", type=str, required=True, help="Path to raw ShapeNet obj directory")
    parser.add_argument("--output", type=str, required=True, help="Output directory for npz files")
    args = parser.parse_args()
    
    in_dir = Path(args.input)
    out_dir = Path(args.output)
    out_dir.mkdir(parents=True, exist_ok=True)
    
    # Note: ShapeNet requires academic registration. Ensure you comply with the license.
    print(f"Processing meshes from {in_dir} to {out_dir}")
    
    count = 0
    for root, _, files in os.walk(in_dir):
        for file in files:
            if file.endswith('.obj'):
                obj_path = Path(root) / file
                rel_path = obj_path.relative_to(in_dir)
                out_npz = out_dir / str(rel_path).replace('.obj', '.npz')
                out_npz.parent.mkdir(parents=True, exist_ok=True)
                
                if process_mesh(obj_path, out_npz):
                    count += 1
                    if count % 100 == 0:
                        print(f"Processed {count} meshes")

if __name__ == "__main__":
    main()

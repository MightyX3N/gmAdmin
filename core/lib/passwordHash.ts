import bcrypt from 'bcryptjs';

/**
 * Replacements for FXServer's GetPasswordHash / VerifyPasswordHash natives.
 * FXServer used bcrypt too, so hashes from an imported gmAdmin admins.json keep working.
 */
export const GetPasswordHash = (password: string) => {
    return bcrypt.hashSync(password, 11);
};

export const VerifyPasswordHash = (password: string, hash: string) => {
    try {
        return bcrypt.compareSync(password, hash);
    } catch (error) {
        return false;
    }
};

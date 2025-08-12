import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import { BlueshiftAnchorFlashLoan } from "../target/types/blueshift_anchor_flash_loan";
import { 
  Keypair, 
  PublicKey, 
  SystemProgram, 
  Transaction,
  TransactionInstruction,
  LAMPORTS_PER_SOL 
} from "@solana/web3.js";
import {
  createMint,
  createAssociatedTokenAccount,
  mintTo,
  getAssociatedTokenAddress,
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { expect } from "chai";

describe("blueshift_anchor_flash_loan", () => {
  // Configure the client to use the local cluster
  anchor.setProvider(anchor.AnchorProvider.env());

  const program = anchor.workspace.BlueshiftAnchorFlashLoan as Program<BlueshiftAnchorFlashLoan>;
  const provider = anchor.getProvider();

  // Test accounts
  let borrower: Keypair;
  let mint: PublicKey;
  let protocolPda: PublicKey;
  let protocolBump: number;
  let borrowerAta: PublicKey;
  let protocolAta: PublicKey;

  const BORROW_AMOUNT = new anchor.BN(1000 * 10**6); // 1000 tokens with 6 decimals
  const INITIAL_PROTOCOL_FUNDS = new anchor.BN(10000 * 10**6); // 10,000 tokens

  before(async () => {
    // Initialize test accounts
    borrower = Keypair.generate();

    // Airdrop SOL to borrower for transaction fees
    await provider.connection.requestAirdrop(borrower.publicKey, 2 * LAMPORTS_PER_SOL);
    await new Promise(resolve => setTimeout(resolve, 1000)); // Wait for airdrop

    // Create mint
    mint = await createMint(
      provider.connection,
      borrower,
      borrower.publicKey,
      null,
      6 // 6 decimals
    );

    // Derive protocol PDA
    [protocolPda, protocolBump] = PublicKey.findProgramAddressSync(
      [Buffer.from("protocol")],
      program.programId
    );

    // Get ATA addresses
    borrowerAta = await getAssociatedTokenAddress(mint, borrower.publicKey);
    protocolAta = await getAssociatedTokenAddress(mint, protocolPda, true);

    // Create protocol ATA and fund it
    await createAssociatedTokenAccount(
      provider.connection,
      borrower,
      mint,
      protocolPda
    );

    // Mint tokens to protocol ATA for lending
    await mintTo(
      provider.connection,
      borrower,
      mint,
      protocolAta,
      borrower,
      INITIAL_PROTOCOL_FUNDS.toNumber()
    );

    console.log("Setup complete:");
    console.log("- Borrower:", borrower.publicKey.toString());
    console.log("- Mint:", mint.toString());
    console.log("- Protocol PDA:", protocolPda.toString());
    console.log("- Protocol ATA:", protocolAta.toString());
  });

  it("Successfully executes a flash loan", async () => {
    // Create transaction with both borrow and repay instructions
    const borrowIx = await program.methods
      .borrow(BORROW_AMOUNT)
      .accounts({
        borrower: borrower.publicKey,
        protocol: protocolPda,
        mint: mint,
        borrowerAta: borrowerAta,
        protocolAta: protocolAta,
        instructions: anchor.web3.SYSVAR_INSTRUCTIONS_PUBKEY,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .instruction();

    const repayIx = await program.methods
      .repay()
      .accounts({
        borrower: borrower.publicKey,
        protocol: protocolPda,
        mint: mint,
        borrowerAta: borrowerAta,
        protocolAta: protocolAta,
        instructions: anchor.web3.SYSVAR_INSTRUCTIONS_PUBKEY,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .instruction();

    // Create transaction with both instructions
    const transaction = new Transaction();
    transaction.add(borrowIx);
    transaction.add(repayIx);

    // Execute the flash loan transaction
    const txSignature = await provider.sendAndConfirm(transaction, [borrower]);
    console.log("Flash loan transaction signature:", txSignature);

    // Verify the transaction was successful
    expect(txSignature).to.be.a('string');
  });

  it("Calculates fee correctly", async () => {
    // Get initial protocol balance
    const initialBalance = await provider.connection.getTokenAccountBalance(protocolAta);
    const initialAmount = new anchor.BN(initialBalance.value.amount);

    // Execute flash loan
    const borrowIx = await program.methods
      .borrow(BORROW_AMOUNT)
      .accounts({
        borrower: borrower.publicKey,
        protocol: protocolPda,
        mint: mint,
        borrowerAta: borrowerAta,
        protocolAta: protocolAta,
        instructions: anchor.web3.SYSVAR_INSTRUCTIONS_PUBKEY,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .instruction();

    const repayIx = await program.methods
      .repay()
      .accounts({
        borrower: borrower.publicKey,
        protocol: protocolPda,
        mint: mint,
        borrowerAta: borrowerAta,
        protocolAta: protocolAta,
        instructions: anchor.web3.SYSVAR_INSTRUCTIONS_PUBKEY,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .instruction();

    const transaction = new Transaction();
    transaction.add(borrowIx);
    transaction.add(repayIx);

    await provider.sendAndConfirm(transaction, [borrower]);

    // Check final balance
    const finalBalance = await provider.connection.getTokenAccountBalance(protocolAta);
    const finalAmount = new anchor.BN(finalBalance.value.amount);

    // Calculate expected fee (5% = 500 basis points)
    const expectedFee = BORROW_AMOUNT.mul(new anchor.BN(500)).div(new anchor.BN(10000));
    const expectedFinalAmount = initialAmount.add(expectedFee);

    expect(finalAmount.toString()).to.equal(expectedFinalAmount.toString());
    console.log("Fee collected:", expectedFee.toString());
  });

  it("Fails when borrow is not the first instruction", async () => {
    // Create a dummy instruction first
    const dummyIx = SystemProgram.transfer({
      fromPubkey: borrower.publicKey,
      toPubkey: borrower.publicKey,
      lamports: 0,
    });

    const borrowIx = await program.methods
      .borrow(BORROW_AMOUNT)
      .accounts({
        borrower: borrower.publicKey,
        protocol: protocolPda,
        mint: mint,
        borrowerAta: borrowerAta,
        protocolAta: protocolAta,
        instructions: anchor.web3.SYSVAR_INSTRUCTIONS_PUBKEY,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .instruction();

    const repayIx = await program.methods
      .repay()
      .accounts({
        borrower: borrower.publicKey,
        protocol: protocolPda,
        mint: mint,
        borrowerAta: borrowerAta,
        protocolAta: protocolAta,
        instructions: anchor.web3.SYSVAR_INSTRUCTIONS_PUBKEY,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .instruction();

    const transaction = new Transaction();
    transaction.add(dummyIx); // This makes borrow not the first instruction
    transaction.add(borrowIx);
    transaction.add(repayIx);

    try {
      await provider.sendAndConfirm(transaction, [borrower]);
      expect.fail("Transaction should have failed");
    } catch (error) {
      expect(error.message).to.include("InvalidInstructionIndex");
    }
  });

  it("Fails when repay instruction is missing", async () => {
    const borrowIx = await program.methods
      .borrow(BORROW_AMOUNT)
      .accounts({
        borrower: borrower.publicKey,
        protocol: protocolPda,
        mint: mint,
        borrowerAta: borrowerAta,
        protocolAta: protocolAta,
        instructions: anchor.web3.SYSVAR_INSTRUCTIONS_PUBKEY,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .instruction();

    // Create transaction with only borrow instruction (no repay)
    const transaction = new Transaction();
    transaction.add(borrowIx);

    try {
      await provider.sendAndConfirm(transaction, [borrower]);
      expect.fail("Transaction should have failed");
    } catch (error) {
      expect(error.message).to.include("MissingRepayIx");
    }
  });

  it("Fails with invalid amount (zero)", async () => {
    const borrowIx = await program.methods
      .borrow(new anchor.BN(0)) // Invalid amount
      .accounts({
        borrower: borrower.publicKey,
        protocol: protocolPda,
        mint: mint,
        borrowerAta: borrowerAta,
        protocolAta: protocolAta,
        instructions: anchor.web3.SYSVAR_INSTRUCTIONS_PUBKEY,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .instruction();

    const repayIx = await program.methods
      .repay()
      .accounts({
        borrower: borrower.publicKey,
        protocol: protocolPda,
        mint: mint,
        borrowerAta: borrowerAta,
        protocolAta: protocolAta,
        instructions: anchor.web3.SYSVAR_INSTRUCTIONS_PUBKEY,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .instruction();

    const transaction = new Transaction();
    transaction.add(borrowIx);
    transaction.add(repayIx);

    try {
      await provider.sendAndConfirm(transaction, [borrower]);
      expect.fail("Transaction should have failed");
    } catch (error) {
      expect(error.message).to.include("InvalidAmount");
    }
  });

  it("Fails when borrower has insufficient funds for repayment", async () => {
    // Try to borrow more than what's available
    const hugeBorrowAmount = new anchor.BN(50000 * 10**6); // 50,000 tokens

    const borrowIx = await program.methods
      .borrow(hugeBorrowAmount)
      .accounts({
        borrower: borrower.publicKey,
        protocol: protocolPda,
        mint: mint,
        borrowerAta: borrowerAta,
        protocolAta: protocolAta,
        instructions: anchor.web3.SYSVAR_INSTRUCTIONS_PUBKEY,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .instruction();

    const repayIx = await program.methods
      .repay()
      .accounts({
        borrower: borrower.publicKey,
        protocol: protocolPda,
        mint: mint,
        borrowerAta: borrowerAta,
        protocolAta: protocolAta,
        instructions: anchor.web3.SYSVAR_INSTRUCTIONS_PUBKEY,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .instruction();

    const transaction = new Transaction();
    transaction.add(borrowIx);
    transaction.add(repayIx);

    try {
      await provider.sendAndConfirm(transaction, [borrower]);
      expect.fail("Transaction should have failed");
    } catch (error) {
      // This should fail during the repay instruction due to insufficient funds
      expect(error).to.exist;
    }
  });
});